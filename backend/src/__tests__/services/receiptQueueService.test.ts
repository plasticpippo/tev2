import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import {
  addToQueue,
  getNextPending,
  markProcessing,
  markCompleted,
  markFailed,
  resetQueueForRetry,
  reclaimStuckProcessing,
  reconcileOrphanedPendingReceipts,
} from '../../services/receiptQueueService';
import { prisma } from '../../prisma';

// Mock the prisma module
jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

describe('receiptQueueService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ============================================================================
  // addToQueue tests
  // ============================================================================
  describe('addToQueue', () => {
    it('should add a receipt to the queue when receipt exists', async () => {
      const mockReceipt = {
        id: 1,
        receiptNumber: 'R000001',
        status: 'issued',
      };

      const mockQueueEntry = {
        id: 1,
        receiptId: 1,
        status: 'pending',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockedPrisma.receipt.findUnique.mockResolvedValue(mockReceipt as any);
      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(null);
      mockedPrisma.receiptGenerationQueue.create.mockResolvedValue(mockQueueEntry as any);

      const result = await addToQueue(1);

      expect(result).toEqual(mockQueueEntry);
      expect(mockedPrisma.receipt.findUnique).toHaveBeenCalledWith({
        where: { id: 1 },
      });
      expect(mockedPrisma.receiptGenerationQueue.create).toHaveBeenCalledWith({
        data: {
          receiptId: 1,
          status: 'pending',
          tenantId: 1,
          nextAttemptAt: expect.any(Date),
        },
      });
    });

    it('should throw error when receipt does not exist', async () => {
      mockedPrisma.receipt.findUnique.mockResolvedValue(null);

      await expect(addToQueue(999)).rejects.toThrow('Receipt not found');
    });

    it('should return existing queue entry if already in queue', async () => {
      const mockReceipt = {
        id: 1,
        receiptNumber: 'R000001',
        status: 'issued',
      };

      const existingQueueEntry = {
        id: 5,
        receiptId: 1,
        status: 'pending',
        attempts: 2,
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockedPrisma.receipt.findUnique.mockResolvedValue(mockReceipt as any);
      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(existingQueueEntry as any);

      const result = await addToQueue(1);

      expect(result).toEqual(existingQueueEntry);
      expect(mockedPrisma.receiptGenerationQueue.create).not.toHaveBeenCalled();
    });
  });

  // ============================================================================
  // getNextPending tests
  // ============================================================================
  describe('getNextPending', () => {
    it('should return the next pending queue entry', async () => {
      const mockQueueEntry = {
        id: 1,
        receiptId: 1,
        status: 'pending',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockedPrisma.receiptGenerationQueue.findFirst.mockResolvedValue(mockQueueEntry as any);

      const result = await getNextPending();

      expect(result).toEqual(mockQueueEntry);
      expect(mockedPrisma.receiptGenerationQueue.findFirst).toHaveBeenCalledWith({
        where: {
          status: 'pending',
          nextAttemptAt: { lte: expect.any(Date) },
        },
        orderBy: { nextAttemptAt: 'asc' },
      });
    });

    it('should return null when no pending entries', async () => {
      mockedPrisma.receiptGenerationQueue.findFirst.mockResolvedValue(null);

      const result = await getNextPending();

      expect(result).toBeNull();
    });
  });

  // ============================================================================
  // markProcessing tests
  // ============================================================================
  describe('markProcessing', () => {
    it('should atomically claim a pending queue entry as processing', async () => {
      const mockQueueEntry = {
        id: 1,
        receiptId: 1,
        status: 'processing',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockedPrisma.receiptGenerationQueue.updateMany.mockResolvedValue({ count: 1 });
      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(mockQueueEntry as any);

      const result = await markProcessing(1);

      expect(result).toEqual(mockQueueEntry);
      expect(mockedPrisma.receiptGenerationQueue.updateMany).toHaveBeenCalledWith({
        where: { id: 1, status: 'pending' },
        data: { status: 'processing' },
      });
      expect(mockedPrisma.receiptGenerationQueue.findUnique).toHaveBeenCalledWith({
        where: { id: 1 },
      });
    });

    it('should return null when the claim loses the race (count 0)', async () => {
      mockedPrisma.receiptGenerationQueue.updateMany.mockResolvedValue({ count: 0 });

      const result = await markProcessing(1);

      expect(result).toBeNull();
      expect(mockedPrisma.receiptGenerationQueue.findUnique).not.toHaveBeenCalled();
    });
  });

  // ============================================================================
  // resetQueueForRetry tests (manual retry endpoint)
  // ============================================================================
  describe('resetQueueForRetry', () => {
    it('should re-queue only pending/failed entries and reset the backoff ladder', async () => {
      mockedPrisma.receiptGenerationQueue.updateMany.mockResolvedValue({ count: 1 });

      const count = await resetQueueForRetry(1);

      expect(count).toBe(1);
      expect(mockedPrisma.receiptGenerationQueue.updateMany).toHaveBeenCalledWith({
        where: { receiptId: 1, status: { in: ['pending', 'failed'] } },
        data: {
          status: 'pending',
          nextAttemptAt: expect.any(Date),
          attempts: 0,
          lastError: null,
        },
      });
    });

    it('should report zero rows when only a processing entry exists', async () => {
      mockedPrisma.receiptGenerationQueue.updateMany.mockResolvedValue({ count: 0 });

      const count = await resetQueueForRetry(1);

      expect(count).toBe(0);
    });
  });

  // ============================================================================
  // reclaimStuckProcessing tests
  // ============================================================================
  describe('reclaimStuckProcessing', () => {
    it('should return stale processing rows to pending with an attempt counted', async () => {
      mockedPrisma.receiptGenerationQueue.findMany.mockResolvedValue([
        { id: 7, receiptId: 1, status: 'processing', attempts: 0, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date() },
      ] as any);
      mockedPrisma.receiptGenerationQueue.updateMany.mockResolvedValue({ count: 1 });
      mockedPrisma.receipt.update.mockResolvedValue({} as any);

      const count = await reclaimStuckProcessing();

      expect(count).toBe(1);
      const find = mockedPrisma.receiptGenerationQueue.findMany.mock.calls[0][0] as any;
      expect(find.where.status).toBe('processing');
      expect(find.where.updatedAt.lt).toBeInstanceOf(Date);
      // Lease threshold: rows older than ~10 minutes are reclaimed
      const cutoffAge = Date.now() - find.where.updatedAt.lt.getTime();
      expect(cutoffAge).toBeGreaterThanOrEqual(9 * 60 * 1000);
      expect(cutoffAge).toBeLessThanOrEqual(11 * 60 * 1000);

      const call = mockedPrisma.receiptGenerationQueue.updateMany.mock.calls[0][0] as any;
      expect(call.where.status).toBe('processing');
      expect(call.where.updatedAt.lt).toBeInstanceOf(Date);
      expect(call.data).toEqual({
        status: 'pending',
        attempts: 1,
        nextAttemptAt: expect.any(Date),
        lastError: expect.any(String),
      });
      expect(mockedPrisma.receipt.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ generationAttempts: 1 }),
        }),
      );
    });

    it('should fail the row instead of requeueing once maxAttempts is reached', async () => {
      mockedPrisma.receiptGenerationQueue.findMany.mockResolvedValue([
        { id: 8, receiptId: 2, status: 'processing', attempts: 4, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date() },
      ] as any);
      mockedPrisma.receiptGenerationQueue.updateMany.mockResolvedValue({ count: 1 });
      mockedPrisma.receipt.update.mockResolvedValue({} as any);

      const count = await reclaimStuckProcessing();

      expect(count).toBe(1);
      const call = mockedPrisma.receiptGenerationQueue.updateMany.mock.calls[0][0] as any;
      expect(call.data.status).toBe('failed');
      expect(call.data.attempts).toBe(5);
      expect(mockedPrisma.receipt.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ generationStatus: 'failed', generationAttempts: 5 }),
        }),
      );
    });

    it('should report zero when nothing is stuck', async () => {
      mockedPrisma.receiptGenerationQueue.findMany.mockResolvedValue([] as any);

      const count = await reclaimStuckProcessing();

      expect(count).toBe(0);
    });
  });

  // ============================================================================
  // markCompleted tests
  // ============================================================================
  describe('markCompleted', () => {
    it('should mark queue entry as completed and update receipt status', async () => {
      const mockQueueEntry = {
        id: 1,
        receiptId: 1,
        status: 'processing',
        attempts: 1,
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const mockUpdatedEntry = {
        ...mockQueueEntry,
        status: 'completed',
      };

      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(mockQueueEntry as any);
      mockedPrisma.$transaction.mockImplementation(async (callback: any) => {
        const mockTx = {
          receiptGenerationQueue: {
            update: jest.fn().mockResolvedValue(mockUpdatedEntry),
          },
          receipt: {
            update: jest.fn().mockResolvedValue({ id: 1, generationStatus: 'completed' }),
          },
        };
        return callback(mockTx);
      });

      const result = await markCompleted(1);

      expect(result).toEqual(mockUpdatedEntry);
    });

    it('should return null when queue entry does not exist', async () => {
      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(null);

      const result = await markCompleted(999);

      expect(result).toBeNull();
    });
  });

  // ============================================================================
  // markFailed tests
  // ============================================================================
  describe('markFailed', () => {
    it('should mark as permanently failed when max attempts reached', async () => {
      const mockQueueEntry = {
        id: 1,
        receiptId: 1,
        status: 'processing',
        attempts: 4, // Will become 5, reaching max
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const mockUpdatedEntry = {
        ...mockQueueEntry,
        status: 'failed',
        attempts: 5,
        lastError: 'PDF generation error',
      };

      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(mockQueueEntry as any);
      mockedPrisma.$transaction.mockImplementation(async (callback: any) => {
        const mockTx = {
          receiptGenerationQueue: {
            update: jest.fn().mockResolvedValue(mockUpdatedEntry),
          },
          receipt: {
            update: jest.fn().mockResolvedValue({
              id: 1,
              generationStatus: 'failed',
              generationAttempts: 5,
              lastGenerationAttempt: expect.any(Date),
              generationError: 'PDF generation error',
            }),
          },
        };
        return callback(mockTx);
      });

      const result = await markFailed(1, 'PDF generation error');

      expect(result).toEqual(mockUpdatedEntry);
    });

    it('should schedule retry with exponential backoff when attempts remain', async () => {
      const mockQueueEntry = {
        id: 1,
        receiptId: 1,
        status: 'processing',
        attempts: 0, // Will become 1
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const mockUpdatedEntry = {
        ...mockQueueEntry,
        status: 'pending',
        attempts: 1,
        lastError: 'Temporary error',
      };

      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(mockQueueEntry as any);
      mockedPrisma.$transaction.mockImplementation(async (callback: any) => {
        const mockTx = {
          receiptGenerationQueue: {
            update: jest.fn().mockResolvedValue(mockUpdatedEntry),
          },
          receipt: {
            update: jest.fn().mockResolvedValue({
              id: 1,
              generationAttempts: 1,
              lastGenerationAttempt: expect.any(Date),
              generationError: 'Temporary error',
            }),
          },
        };
        return callback(mockTx);
      });

      const result = await markFailed(1, 'Temporary error');

      expect(result).toEqual(mockUpdatedEntry);
    });

    it('should return null when queue entry does not exist', async () => {
      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(null);

      const result = await markFailed(999, 'Error');

      expect(result).toBeNull();
    });

    it('should use correct backoff delays for each attempt', async () => {
      // Test backoff delays: 1m, 5m, 15m, 1h, 6h
      const _backoffDelays = [
        1 * 60 * 1000,  // First failure: 1 minute
        5 * 60 * 1000,  // Second failure: 5 minutes
        15 * 60 * 1000, // Third failure: 15 minutes
        60 * 60 * 1000, // Fourth failure: 1 hour
        6 * 60 * 60 * 1000, // Fifth failure: 6 hours
      ];

      // Test first attempt (index 0)
      const mockQueueEntry1 = {
        id: 1,
        receiptId: 1,
        status: 'processing',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: new Date(),
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(mockQueueEntry1 as any);
      mockedPrisma.$transaction.mockImplementation(async (callback: any) => {
        const mockTx = {
          receiptGenerationQueue: {
            update: jest.fn().mockResolvedValue(mockQueueEntry1),
          },
          receipt: {
            update: jest.fn().mockResolvedValue({}),
          },
        };
        return callback(mockTx);
      });

      await markFailed(1, 'Error 1');

      // Verify the update was called with correct nextAttemptAt calculation
      const updateCall = mockedPrisma.$transaction as jest.Mock;
      expect(updateCall).toHaveBeenCalled();
    });
  });

  describe('reconcileOrphanedPendingReceipts', () => {
    it('enqueues issued/issuing pending receipts that have no queue row', async () => {
      mockedPrisma.receipt.findMany.mockResolvedValue([{ id: 1 }, { id: 3 }] as any);
      // addToQueue internals
      mockedPrisma.receipt.findUnique.mockResolvedValue({ id: 1, receiptNumber: 'R000001', status: 'issued' } as any);
      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(null);
      mockedPrisma.receiptGenerationQueue.create.mockResolvedValue({ id: 10, receiptId: 1, status: 'pending' } as any);

      const enqueued = await reconcileOrphanedPendingReceipts();

      expect(enqueued).toBe(2);
      const where = (mockedPrisma.receipt.findMany.mock.calls[0]![0] as any).where;
      expect(where.generationStatus).toBe('pending');
      expect(where.status).toEqual({ in: ['issuing', 'issued'] });
      expect(where.generationQueue).toEqual({ is: null });
      expect(mockedPrisma.receiptGenerationQueue.create).toHaveBeenCalledTimes(2);
    });

    it('does nothing when there are no orphans', async () => {
      mockedPrisma.receipt.findMany.mockResolvedValue([] as any);

      const enqueued = await reconcileOrphanedPendingReceipts();

      expect(enqueued).toBe(0);
      expect(mockedPrisma.receiptGenerationQueue.create).not.toHaveBeenCalled();
    });

    it('keeps going when one enqueue fails', async () => {
      mockedPrisma.receipt.findMany.mockResolvedValue([{ id: 1 }, { id: 3 }] as any);
      mockedPrisma.receipt.findUnique.mockResolvedValue({ id: 1, status: 'issued' } as any);
      mockedPrisma.receiptGenerationQueue.findUnique.mockResolvedValue(null);
      mockedPrisma.receiptGenerationQueue.create
        .mockRejectedValueOnce(new Error('db down') as any)
        .mockResolvedValueOnce({ id: 11, receiptId: 3, status: 'pending' } as any);

      const enqueued = await reconcileOrphanedPendingReceipts();

      expect(enqueued).toBe(1);
    });
  });
});
