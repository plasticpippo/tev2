import { prisma } from '../prisma';

const BACKOFF_DELAYS = [
  1 * 60 * 1000,
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];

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
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
  });

  if (!invoice) {
    throw new Error('Invoice not found');
  }

  const existingEntry = await prisma.invoiceGenerationQueue.findUnique({
    where: { invoiceId },
  });

  if (existingEntry) {
    return existingEntry;
  }

  const queueEntry = await prisma.invoiceGenerationQueue.create({
    data: {
      invoiceId,
      status: 'pending',
      nextAttemptAt: new Date(),
    },
  });

  return queueEntry;
}

export async function getNextPendingInvoice(): Promise<InvoiceGenerationQueueEntry | null> {
  const queueEntry = await prisma.invoiceGenerationQueue.findFirst({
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
  const queueEntry = await prisma.invoiceGenerationQueue.findUnique({
    where: { id: queueId },
  });

  if (!queueEntry) {
    return null;
  }

  return prisma.invoiceGenerationQueue.update({
    where: { id: queueId },
    data: {
      status: 'processing',
    },
  });
}

export async function markInvoiceCompleted(queueId: number): Promise<InvoiceGenerationQueueEntry | null> {
  const queueEntry = await prisma.invoiceGenerationQueue.findUnique({
    where: { id: queueId },
  });

  if (!queueEntry) {
    return null;
  }

  const result = await prisma.$transaction(async (tx) => {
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
  const queueEntry = await prisma.invoiceGenerationQueue.findUnique({
    where: { id: queueId },
  });

  if (!queueEntry) {
    return null;
  }

  const newAttempts = queueEntry.attempts + 1;
  const maxAttempts = queueEntry.maxAttempts;

  if (newAttempts >= maxAttempts) {
    const result = await prisma.$transaction(async (tx) => {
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

  const result = await prisma.$transaction(async (tx) => {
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
