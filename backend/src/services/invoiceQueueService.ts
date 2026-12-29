import { getTenantContext } from './tenantContext';
import { db } from '../db';
import { logInfo, logError } from '../utils/logger';

const BACKOFF_DELAYS = [
  1 * 60 * 1000,
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];

// Rows still 'processing' after this long are assumed orphaned by a crash or
// restart (updatedAt doubles as the lease clock - it is bumped on every claim)
const STALE_PROCESSING_MS = 10 * 60 * 1000;

export interface InvoiceGenerationQueueEntry {
  id: number;
  invoiceId: number;
  status: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function addInvoiceToQueue(invoiceId: number): Promise<InvoiceGenerationQueueEntry> {
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
  });

  if (!invoice) {
    throw new Error('Invoice not found');
  }

  const existingEntry = await db.invoiceGenerationQueue.findUnique({
    where: { invoiceId },
  });

  if (existingEntry) {
    return existingEntry;
  }

  const queueEntry = await db.invoiceGenerationQueue.create({
    data: {
      tenantId: getTenantContext(),
      invoiceId,
      status: 'pending',
      nextAttemptAt: new Date(),
    },
  });

  return queueEntry;
}

export async function getNextPendingInvoice(): Promise<InvoiceGenerationQueueEntry | null> {
  const queueEntry = await db.invoiceGenerationQueue.findFirst({
    where: {
      status: 'pending',
      nextAttemptAt: { lte: new Date() },
    },
    orderBy: {
      nextAttemptAt: 'asc',
    },
  });

  return queueEntry;
}

export async function markInvoiceProcessing(queueId: number): Promise<InvoiceGenerationQueueEntry | null> {
  // Atomic claim: the status guard means only one caller can flip a pending
  // row to 'processing' - a concurrent claim (or a row already completed by
  // another path) loses and gets null
  const claim = await db.invoiceGenerationQueue.updateMany({
    where: { id: queueId, status: 'pending' },
    data: {
      status: 'processing',
    },
  });

  if (claim.count === 0) {
    return null;
  }

  return db.invoiceGenerationQueue.findUnique({
    where: { id: queueId },
  });
}

/**
 * Re-queues an invoice's entry for a manual retry. Only touches rows that are
 * not currently being processed, and resets the backoff ladder so a retried
 * entry gets the full attempt budget again.
 */
export async function resetInvoiceQueueForRetry(invoiceId: number): Promise<number> {
  const result = await db.invoiceGenerationQueue.updateMany({
    where: { invoiceId, status: { in: ['pending', 'failed'] } },
    data: {
      status: 'pending',
      nextAttemptAt: new Date(),
      attempts: 0,
      lastError: null,
    },
  });

  return result.count;
}

/**
 * Returns rows stuck in 'processing' (e.g. by a crash mid-batch) to the retry
 * ladder: the crashed attempt counts, so a deterministic crash transitions to
 * 'failed' at maxAttempts instead of re-firing forever (mirrors markInvoiceFailed).
 */
export async function reclaimStuckInvoiceProcessing(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_PROCESSING_MS);

  const stuck = await db.invoiceGenerationQueue.findMany({
    where: {
      status: 'processing',
      updatedAt: { lt: cutoff },
    },
  });

  let reclaimed = 0;
  for (const entry of stuck) {
    const attempts = entry.attempts + 1;
    const exhausted = attempts >= entry.maxAttempts;
    const error = 'Reclaimed: stuck in processing (worker crash)';

    // status+lease guard: a worker that is merely slow (not dead) keeps its row
    const claim = await db.invoiceGenerationQueue.updateMany({
      where: { id: entry.id, status: 'processing', updatedAt: { lt: cutoff } },
      data: exhausted
        ? { status: 'failed', attempts, lastError: error }
        : { status: 'pending', attempts, nextAttemptAt: new Date(), lastError: error },
    });

    if (claim.count === 0) {
      continue;
    }

    await db.invoice.update({
      where: { id: entry.invoiceId },
      data: {
        ...(exhausted && { generationStatus: 'failed' as const }),
        generationAttempts: attempts,
        lastGenerationAttempt: new Date(),
        generationError: error,
      },
    });

    reclaimed++;
  }

  if (reclaimed > 0) {
    logInfo(`Reclaimed ${reclaimed} stuck invoice generation queue entr${reclaimed === 1 ? 'y' : 'ies'}`);
  }

  return reclaimed;
}

export async function markInvoiceCompleted(queueId: number): Promise<InvoiceGenerationQueueEntry | null> {
  const queueEntry = await db.invoiceGenerationQueue.findUnique({
    where: { id: queueId },
  });

  if (!queueEntry) {
    return null;
  }

  const result = await db.$transaction(async (tx) => {
    const updatedEntry = await tx.invoiceGenerationQueue.update({
      where: { id: queueId },
      data: {
        status: 'completed',
      },
    });

    await tx.invoice.update({
      where: { id: updatedEntry.invoiceId },
      data: {
        generationStatus: 'completed',
      },
    });

    return updatedEntry;
  });

  return result;
}

export async function markInvoiceFailed(queueId: number, error: string): Promise<InvoiceGenerationQueueEntry | null> {
  const queueEntry = await db.invoiceGenerationQueue.findUnique({
    where: { id: queueId },
  });

  if (!queueEntry) {
    return null;
  }

  const newAttempts = queueEntry.attempts + 1;
  const maxAttempts = queueEntry.maxAttempts;

  if (newAttempts >= maxAttempts) {
    const result = await db.$transaction(async (tx) => {
      const updatedEntry = await tx.invoiceGenerationQueue.update({
        where: { id: queueId },
        data: {
          status: 'failed',
          attempts: newAttempts,
          lastError: error,
        },
      });

      await tx.invoice.update({
        where: { id: updatedEntry.invoiceId },
        data: {
          generationStatus: 'failed',
          generationAttempts: newAttempts,
          lastGenerationAttempt: new Date(),
          generationError: error,
        },
      });

      return updatedEntry;
    });

    return result;
  }

  const backoffIndex = Math.min(newAttempts - 1, BACKOFF_DELAYS.length - 1);
  const nextAttemptAt = new Date(Date.now() + BACKOFF_DELAYS[backoffIndex]);

  const result = await db.$transaction(async (tx) => {
    const updatedEntry = await tx.invoiceGenerationQueue.update({
      where: { id: queueId },
      data: {
        status: 'pending',
        attempts: newAttempts,
        nextAttemptAt,
        lastError: error,
      },
    });

    await tx.invoice.update({
      where: { id: updatedEntry.invoiceId },
      data: {
        generationAttempts: newAttempts,
        lastGenerationAttempt: new Date(),
        generationError: error,
      },
    });

    return updatedEntry;
  });

  return result;
}

/**
 * Reconcile orphaned invoices: issued/issuing with generationStatus 'pending'
 * but no queue row (legacy pre-queue data, or a producer that set the status
 * without enqueueing). Mirrors reconcileOrphanedPendingReceipts.
 */
// ponytail: unbounded findMany per 30s tick — fine at bar scale; index if it ever matters.
export async function reconcileOrphanedPendingInvoices(): Promise<number> {
  const orphans = await db.invoice.findMany({
    where: {
      generationStatus: 'pending',
      status: { in: ['issuing', 'issued'] },
      generationQueue: { is: null },
    },
    select: { id: true },
  });

  let enqueued = 0;
  for (const { id } of orphans) {
    try {
      await addInvoiceToQueue(id);
      enqueued += 1;
      logInfo(`Reconciled orphaned pending invoice ${id} into generation queue`);
    } catch (error) {
      logError(`Failed to reconcile orphaned pending invoice ${id}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }
  return enqueued;
}
