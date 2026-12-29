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

export interface ReceiptGenerationQueueEntry {
  id: number;
  receiptId: number;
  status: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function addToQueue(receiptId: number): Promise<ReceiptGenerationQueueEntry> {
  const receipt = await db.receipt.findUnique({
    where: { id: receiptId },
  });

  if (!receipt) {
    throw new Error('Receipt not found');
  }

  const existingEntry = await db.receiptGenerationQueue.findUnique({
    where: { receiptId },
  });

  if (existingEntry) {
    return existingEntry;
  }

  const queueEntry = await db.receiptGenerationQueue.create({
    data: {
      tenantId: getTenantContext(),
      receiptId,
      status: 'pending',
      nextAttemptAt: new Date(),
    },
  });

  return queueEntry;
}

export async function getNextPending(): Promise<ReceiptGenerationQueueEntry | null> {
  const queueEntry = await db.receiptGenerationQueue.findFirst({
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

export async function markProcessing(queueId: number): Promise<ReceiptGenerationQueueEntry | null> {
  // Atomic claim: the status guard means only one caller can flip a pending
  // row to 'processing' - a concurrent claim (or a row already completed by
  // another path) loses and gets null
  const claim = await db.receiptGenerationQueue.updateMany({
    where: { id: queueId, status: 'pending' },
    data: {
      status: 'processing',
    },
  });

  if (claim.count === 0) {
    return null;
  }

  const updatedEntry = await db.receiptGenerationQueue.findUnique({
    where: { id: queueId },
  });

  return updatedEntry;
}

/**
 * Re-queues a receipt's entry for a manual retry. Only touches rows that are
 * not currently being processed, and resets the backoff ladder so a retried
 * entry gets the full attempt budget again.
 */
export async function resetQueueForRetry(receiptId: number): Promise<number> {
  const result = await db.receiptGenerationQueue.updateMany({
    where: { receiptId, status: { in: ['pending', 'failed'] } },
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
 * 'failed' at maxAttempts instead of re-firing forever (mirrors markFailed).
 */
export async function reclaimStuckProcessing(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_PROCESSING_MS);

  const stuck = await db.receiptGenerationQueue.findMany({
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
    const claim = await db.receiptGenerationQueue.updateMany({
      where: { id: entry.id, status: 'processing', updatedAt: { lt: cutoff } },
      data: exhausted
        ? { status: 'failed', attempts, lastError: error }
        : { status: 'pending', attempts, nextAttemptAt: new Date(), lastError: error },
    });

    if (claim.count === 0) {
      continue;
    }

    await db.receipt.update({
      where: { id: entry.receiptId },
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
    logInfo(`Reclaimed ${reclaimed} stuck receipt generation queue entr${reclaimed === 1 ? 'y' : 'ies'}`);
  }

  return reclaimed;
}

export async function markCompleted(queueId: number): Promise<ReceiptGenerationQueueEntry | null> {
  const queueEntry = await db.receiptGenerationQueue.findUnique({
    where: { id: queueId },
  });

  if (!queueEntry) {
    return null;
  }

  const result = await db.$transaction(async (tx) => {
    const updatedEntry = await tx.receiptGenerationQueue.update({
      where: { id: queueId },
      data: {
        status: 'completed',
      },
    });

    await tx.receipt.update({
      where: { id: updatedEntry.receiptId },
      data: {
        generationStatus: 'completed',
      },
    });

    return updatedEntry;
  });

  return result;
}

export async function markFailed(queueId: number, error: string): Promise<ReceiptGenerationQueueEntry | null> {
  const queueEntry = await db.receiptGenerationQueue.findUnique({
    where: { id: queueId },
  });

  if (!queueEntry) {
    return null;
  }

  const newAttempts = queueEntry.attempts + 1;
  const maxAttempts = queueEntry.maxAttempts;

  if (newAttempts >= maxAttempts) {
    const result = await db.$transaction(async (tx) => {
      const updatedEntry = await tx.receiptGenerationQueue.update({
        where: { id: queueId },
        data: {
          status: 'failed',
          attempts: newAttempts,
          lastError: error,
        },
      });

      await tx.receipt.update({
        where: { id: updatedEntry.receiptId },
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
    const updatedEntry = await tx.receiptGenerationQueue.update({
      where: { id: queueId },
      data: {
        status: 'pending',
        attempts: newAttempts,
        nextAttemptAt,
        lastError: error,
      },
    });

    await tx.receipt.update({
      where: { id: updatedEntry.receiptId },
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

export const receiptQueueService = {
  addToQueue,
  getNextPending,
  markProcessing,
  markCompleted,
  markFailed,
  resetQueueForRetry,
  reclaimStuckProcessing,
};

/**
 * Reconcile orphaned receipts: issued/issuing with generationStatus 'pending'
 * but no queue row (legacy pre-queue data, or a producer that set the status
 * without enqueueing). The worker only reads the queue table, so without this
 * they spin "pending" forever. Enqueue them so normal processing heals them.
 */
// ponytail: unbounded findMany per 30s tick — fine at bar scale (thousands of
// rows); add a partial index on (generation_status, status) if it ever shows up in EXPLAIN.
export async function reconcileOrphanedPendingReceipts(): Promise<number> {
  const orphans = await db.receipt.findMany({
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
      await addToQueue(id);
      enqueued += 1;
      logInfo(`Reconciled orphaned pending receipt ${id} into generation queue`);
    } catch (error) {
      logError(`Failed to reconcile orphaned pending receipt ${id}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }
  return enqueued;
}
