import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import {
  addInvoiceToQueue,
  markInvoiceProcessing,
  resetInvoiceQueueForRetry,
  reclaimStuckInvoiceProcessing,
  reconcileOrphanedPendingInvoices,
} from '../../services/invoiceQueueService';
import { prisma } from '../../prisma';

// Mock the prisma module
jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

describe('invoiceQueueService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('addInvoiceToQueue', () => {
    it('should enqueue an invoice when it exists and is not queued', async () => {
      mockedPrisma.invoice.findUnique.mockResolvedValue({ id: 1, status: 'issued' } as any);
      mockedPrisma.invoiceGenerationQueue.findUnique.mockResolvedValue(null);
      mockedPrisma.invoiceGenerationQueue.create.mockResolvedValue({
        id: 1,
        invoiceId: 1,
        status: 'pending',
      } as any);

      const result = await addInvoiceToQueue(1);

      expect(result).toMatchObject({ invoiceId: 1, status: 'pending' });
      expect(mockedPrisma.invoiceGenerationQueue.create).toHaveBeenCalledWith({
        data: {
          invoiceId: 1,
          status: 'pending',
          tenantId: 1,
          nextAttemptAt: expect.any(Date),
        },
      });
    });

    it('should throw when the invoice does not exist', async () => {
      mockedPrisma.invoice.findUnique.mockResolvedValue(null);

      await expect(addInvoiceToQueue(999)).rejects.toThrow('Invoice not found');
    });
  });

  describe('markInvoiceProcessing', () => {
    it('should atomically claim a pending queue entry as processing', async () => {
      const mockQueueEntry = {
        id: 1,
        invoiceId: 1,
        status: 'processing',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockedPrisma.invoiceGenerationQueue.updateMany.mockResolvedValue({ count: 1 });
      mockedPrisma.invoiceGenerationQueue.findUnique.mockResolvedValue(mockQueueEntry as any);

      const result = await markInvoiceProcessing(1);

      expect(result).toEqual(mockQueueEntry);
      expect(mockedPrisma.invoiceGenerationQueue.updateMany).toHaveBeenCalledWith({
        where: { id: 1, status: 'pending' },
        data: { status: 'processing' },
      });
    });

    it('should return null when the claim loses the race (count 0)', async () => {
      mockedPrisma.invoiceGenerationQueue.updateMany.mockResolvedValue({ count: 0 });

      const result = await markInvoiceProcessing(1);

      expect(result).toBeNull();
      expect(mockedPrisma.invoiceGenerationQueue.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('resetInvoiceQueueForRetry', () => {
    it('should re-queue only pending/failed entries and reset the backoff ladder', async () => {
      mockedPrisma.invoiceGenerationQueue.updateMany.mockResolvedValue({ count: 1 });

      const count = await resetInvoiceQueueForRetry(1);

      expect(count).toBe(1);
      expect(mockedPrisma.invoiceGenerationQueue.updateMany).toHaveBeenCalledWith({
        where: { invoiceId: 1, status: { in: ['pending', 'failed'] } },
        data: {
          status: 'pending',
          nextAttemptAt: expect.any(Date),
          attempts: 0,
          lastError: null,
        },
      });
    });

    it('should report zero rows when only a processing entry exists', async () => {
      mockedPrisma.invoiceGenerationQueue.updateMany.mockResolvedValue({ count: 0 });

      const count = await resetInvoiceQueueForRetry(1);

      expect(count).toBe(0);
    });
  });

  describe('reclaimStuckInvoiceProcessing', () => {
    it('should return stale processing rows to pending with an attempt counted', async () => {
      mockedPrisma.invoiceGenerationQueue.findMany.mockResolvedValue([
        { id: 9, invoiceId: 3, status: 'processing', attempts: 0, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date() },
      ] as any);
      mockedPrisma.invoiceGenerationQueue.updateMany.mockResolvedValue({ count: 1 });
      mockedPrisma.invoice.update.mockResolvedValue({} as any);

      const count = await reclaimStuckInvoiceProcessing();

      expect(count).toBe(1);
      const find = mockedPrisma.invoiceGenerationQueue.findMany.mock.calls[0][0] as any;
      expect(find.where.status).toBe('processing');
      expect(find.where.updatedAt.lt).toBeInstanceOf(Date);
      // Lease threshold: rows older than ~10 minutes are reclaimed
      const cutoffAge = Date.now() - find.where.updatedAt.lt.getTime();
      expect(cutoffAge).toBeGreaterThanOrEqual(9 * 60 * 1000);
      expect(cutoffAge).toBeLessThanOrEqual(11 * 60 * 1000);

      const call = mockedPrisma.invoiceGenerationQueue.updateMany.mock.calls[0][0] as any;
      expect(call.data).toEqual({
        status: 'pending',
        attempts: 1,
        nextAttemptAt: expect.any(Date),
        lastError: expect.any(String),
      });
      expect(mockedPrisma.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ generationAttempts: 1 }),
        }),
      );
    });

    it('should fail the row instead of requeueing once maxAttempts is reached', async () => {
      mockedPrisma.invoiceGenerationQueue.findMany.mockResolvedValue([
        { id: 10, invoiceId: 4, status: 'processing', attempts: 4, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date() },
      ] as any);
      mockedPrisma.invoiceGenerationQueue.updateMany.mockResolvedValue({ count: 1 });
      mockedPrisma.invoice.update.mockResolvedValue({} as any);

      const count = await reclaimStuckInvoiceProcessing();

      expect(count).toBe(1);
      const call = mockedPrisma.invoiceGenerationQueue.updateMany.mock.calls[0][0] as any;
      expect(call.data.status).toBe('failed');
      expect(call.data.attempts).toBe(5);
      expect(mockedPrisma.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ generationStatus: 'failed', generationAttempts: 5 }),
        }),
      );
    });
  });

  describe('reconcileOrphanedPendingInvoices', () => {
    it('enqueues issued/issuing pending invoices that have no queue row', async () => {
      mockedPrisma.invoice.findMany.mockResolvedValue([{ id: 2 }] as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue({ id: 2, invoiceNumber: 'F0002', status: 'issued' } as any);
      mockedPrisma.invoiceGenerationQueue.findUnique.mockResolvedValue(null);
      mockedPrisma.invoiceGenerationQueue.create.mockResolvedValue({ id: 20, invoiceId: 2, status: 'pending' } as any);

      const enqueued = await reconcileOrphanedPendingInvoices();

      expect(enqueued).toBe(1);
      const where = (mockedPrisma.invoice.findMany.mock.calls[0]![0] as any).where;
      expect(where.generationStatus).toBe('pending');
      expect(where.status).toEqual({ in: ['issuing', 'issued'] });
      expect(where.generationQueue).toEqual({ is: null });
    });

    it('does nothing when there are no orphans', async () => {
      mockedPrisma.invoice.findMany.mockResolvedValue([] as any);

      const enqueued = await reconcileOrphanedPendingInvoices();

      expect(enqueued).toBe(0);
      expect(mockedPrisma.invoiceGenerationQueue.create).not.toHaveBeenCalled();
    });
  });
});
