import cron, { ScheduledTask } from 'node-cron';
import { logInfo, logError } from '../utils/logger';
import {
  getNextPending,
  markProcessing,
  markCompleted,
  markFailed,
  reclaimStuckProcessing,
  reconcileOrphanedPendingReceipts,
} from './receiptQueueService';
import {
  getNextPendingInvoice,
  markInvoiceProcessing,
  markInvoiceCompleted,
  markInvoiceFailed,
  reclaimStuckInvoiceProcessing,
  reconcileOrphanedPendingInvoices,
} from './invoiceQueueService';
import * as receiptService from './receiptService';
import * as invoiceService from './invoiceService';
import { renderReceiptPDF, prepareReceiptTemplateData } from './receiptTemplateService';
import { prepareInvoiceTemplateData, generateInvoicePDF } from './invoiceTemplateService';
import { savePDFToStorage } from './pdfService';
import { runAsTenant } from './tenantContext';
import { listActiveTenants } from './tenantList';

const BATCH_SIZE = 10;
const POLL_INTERVAL = '*/30 * * * * *';

let scheduledJob: ScheduledTask | null = null;
let isProcessing = false;
let inFlightBatch: Promise<void> | null = null;

export function initializeGenerationWorker(): void {
  logInfo('Initializing document generation queue worker...');

  scheduledJob = cron.schedule(POLL_INTERVAL, () => {
    // Workers run outside any request; fail-closed extension requires a tenant
    // context. TENANT-MERGE: iterate tenants from the Tenant table and call
    // runAsTenant per tenant instead of hardcoded 1.
    inFlightBatch = runAsTenant(1, () => processQueue());
  });

  logInfo('Document generation queue worker initialized (polling every 30 seconds)');
}

export async function stopGenerationWorker(): Promise<void> {
  if (scheduledJob) {
    scheduledJob.stop();
    scheduledJob = null;
    logInfo('Document generation queue worker stopped');
  }

  // Drain any in-flight batch so a shutdown never strands a row mid-generation
  if (inFlightBatch) {
    await inFlightBatch;
    inFlightBatch = null;
  }
}

async function processQueue(): Promise<void> {
  if (isProcessing) {
    return;
  }

  isProcessing = true;

  try {
    // TENANT-MERGE: switch to db + runAsTenant loop — once db.ts becomes the
    // tenant-scoped client, every claim/reconcile query below is auto-scoped
    // to the tenant set by runAsTenant (receiptQueueService and
    // invoiceQueueService own the queries and need no changes).
    const tenants = await listActiveTenants();
    for (const tenant of tenants) {
      await runAsTenant(tenant.id, () => processQueueForTenant());
    }
  } catch (error) {
    logError(error instanceof Error ? error : 'Error processing generation queue');
  } finally {
    isProcessing = false;
  }
}

async function processQueueForTenant(): Promise<void> {
  try {
    // Recover rows orphaned in 'processing' by a crash or restart
    await reclaimStuckProcessing();
    await reclaimStuckInvoiceProcessing();

    // Heal documents stuck 'pending' with no queue row (legacy data or a
    // producer that set the status without enqueueing)
    await reconcileOrphanedPendingReceipts();
    await reconcileOrphanedPendingInvoices();

    for (let processed = 0; processed < BATCH_SIZE; processed++) {
      const entry = await getNextPending();
      if (!entry) {
        break;
      }

      await processReceiptEntry(entry.id, entry.receiptId);
    }

    for (let processed = 0; processed < BATCH_SIZE; processed++) {
      const entry = await getNextPendingInvoice();
      if (!entry) {
        break;
      }

      await processInvoiceEntry(entry.id, entry.invoiceId);
    }
  } catch (error) {
    logError(error instanceof Error ? error : 'Error processing generation queue');
  } finally {
    isProcessing = false;
  }
}

async function processReceiptEntry(queueId: number, receiptId: number): Promise<void> {
  const claimed = await markProcessing(queueId);

  if (!claimed) {
    // Another worker/path claimed or completed the entry first
    return;
  }

  try {
    const receipt = await receiptService.getReceiptById(receiptId);

    if (!receipt) {
      await markFailed(queueId, 'Receipt no longer exists');
      logError(`Generation queue entry ${queueId}: receipt ${receiptId} not found`);
      return;
    }

    // Already resolved (e.g. by the on-the-fly /pdf endpoint) - just close out the entry
    if (receipt.generationStatus === 'completed' && receipt.pdfPath) {
      await markCompleted(queueId);
      return;
    }

    const templateData = prepareReceiptTemplateData(receipt);
    const pdfResult = await renderReceiptPDF(templateData);
    await savePDFToStorage(pdfResult.buffer, pdfResult.filename);
    await receiptService.updateReceiptPdfPath(receiptId, pdfResult.filename, pdfResult.generatedAt);

    await markCompleted(queueId);

    logInfo(`Generated PDF for receipt ${receiptId} (${receipt.receiptNumber}) via queue`);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unexpected error';
    await markFailed(queueId, errorMessage);
    logError(`Failed to generate PDF for receipt ${receiptId} (queue entry ${queueId}): ${errorMessage}`);
  }
}

async function processInvoiceEntry(queueId: number, invoiceId: number): Promise<void> {
  const claimed = await markInvoiceProcessing(queueId);

  if (!claimed) {
    // Another worker/path claimed or completed the entry first
    return;
  }

  try {
    const invoice = await invoiceService.getInvoiceById(invoiceId);

    if (!invoice) {
      await markInvoiceFailed(queueId, 'Invoice no longer exists');
      logError(`Generation queue entry ${queueId}: invoice ${invoiceId} not found`);
      return;
    }

    // Already resolved (e.g. by the on-the-fly /pdf endpoint) - just close out the entry
    if (invoice.generationStatus === 'completed' && invoice.pdfPath) {
      await markInvoiceCompleted(queueId);
      return;
    }

    const templateData = prepareInvoiceTemplateData(invoice);
    const pdfResult = await generateInvoicePDF(templateData);
    await savePDFToStorage(pdfResult.buffer, pdfResult.filename, 'invoice');
    await invoiceService.updateInvoicePdfPath(invoiceId, pdfResult.filename, pdfResult.generatedAt);

    await markInvoiceCompleted(queueId);

    logInfo(`Generated PDF for invoice ${invoiceId} (${invoice.invoiceNumber}) via queue`);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unexpected error';
    await markInvoiceFailed(queueId, errorMessage);
    logError(`Failed to generate PDF for invoice ${invoiceId} (queue entry ${queueId}): ${errorMessage}`);
  }
}

export default { initializeGenerationWorker, stopGenerationWorker };
