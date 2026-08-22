import cron, { ScheduledTask } from 'node-cron';
import { logInfo, logError } from '../utils/logger';
import {
  getNextPending,
  markProcessing,
  markCompleted,
  markFailed,
} from './receiptQueueService';
import {
  getNextPendingInvoice,
  markInvoiceProcessing,
  markInvoiceCompleted,
  markInvoiceFailed,
} from './invoiceQueueService';
import * as receiptService from './receiptService';
import * as invoiceService from './invoiceService';
import { renderReceiptPDF, prepareReceiptTemplateData } from './receiptTemplateService';
import { prepareInvoiceTemplateData, generateInvoicePDF } from './invoiceTemplateService';
import { savePDFToStorage } from './pdfService';

const BATCH_SIZE = 10;
const POLL_INTERVAL = '*/30 * * * * *';

let scheduledJob: ScheduledTask | null = null;
let isProcessing = false;

export function initializeGenerationWorker(): void {
  logInfo('Initializing document generation queue worker...');

  scheduledJob = cron.schedule(POLL_INTERVAL, async () => {
    await processQueue();
  });

  logInfo('Document generation queue worker initialized (polling every 30 seconds)');
}

export function stopGenerationWorker(): void {
  if (scheduledJob) {
    scheduledJob.stop();
    scheduledJob = null;
    logInfo('Document generation queue worker stopped');
  }
}

async function processQueue(): Promise<void> {
  if (isProcessing) {
    return;
  }

  isProcessing = true;

  try {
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
  await markProcessing(queueId);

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
  await markInvoiceProcessing(queueId);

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
