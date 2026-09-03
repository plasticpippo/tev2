import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../../prisma';
import { initializeEmailWorker } from '../../services/emailQueueWorker';
import * as emailService from '../../services/emailService';

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

jest.mock('../../services/emailService', () => ({
  sendEmail: jest.fn().mockResolvedValue({ success: true }),
  closeTransporter: jest.fn(),
}));

// Capture the cron callback so processQueue can be driven deterministically
let cronCallback: () => Promise<void>;
jest.mock('node-cron', () => ({
  schedule: (_expr: string, cb: () => Promise<void>) => {
    cronCallback = cb;
    return { stop: jest.fn() };
  },
}));

jest.mock('../../config/storage', () => ({
  STORAGE_PATH: '/tmp/storage',
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;
const mockedSendEmail = emailService.sendEmail as jest.Mock;

const updateManyArgs = (callIndex: number) =>
  mockedPrisma.emailQueue.updateMany.mock.calls[callIndex]![0] as {
    where?: { status?: string; processedAt?: unknown; id?: string };
    data?: { status?: string; processedAt?: unknown };
  };

describe('emailQueueWorker — atomic claim + reaper (item 21)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    initializeEmailWorker();
  });

  const job = (id: string) => ({
    id,
    receiptId: 1,
    recipientEmail: 'a@b.c',
    subject: 's',
    htmlContent: '<p>h</p>',
    textContent: 't',
    attachmentPath: null,
    attachmentFilename: null,
    status: 'pending',
    priority: 0,
    attempts: 0,
    maxAttempts: 5,
    nextAttemptAt: null,
    lastError: null,
    createdAt: new Date(),
    processedAt: null,
    sentAt: null,
  }) as any;

  it('runs the reaper (processing + stale lease → pending) before claiming', async () => {
    mockedPrisma.emailQueue.updateMany.mockResolvedValue({ count: 0 } as any);
    mockedPrisma.emailQueue.findMany.mockResolvedValue([]);
    await cronCallback!();

    const reaper = updateManyArgs(0);
    expect(reaper.where!.status).toBe('processing');
    expect(reaper.where!.processedAt).toBeDefined();
    expect(reaper.data!.status).toBe('pending');
  });

  it('claims atomically (pending→processing with status guard) and skips lost races', async () => {
    mockedPrisma.emailQueue.updateMany.mockResolvedValue({ count: 0 } as any); // reaper + lost claim
    mockedPrisma.emailQueue.findMany.mockResolvedValue([job('j1')]);

    await cronCallback!();

    const claim = updateManyArgs(1);
    expect(claim.where).toEqual({ id: 'j1', status: 'pending' });
    expect(claim.data!.status).toBe('processing');
    expect(claim.data!.processedAt).toBeInstanceOf(Date);
    // Lost the race (count 0) → no email sent
    expect(mockedSendEmail).not.toHaveBeenCalled();
  });

  it('sends the email after winning the claim', async () => {
    mockedPrisma.emailQueue.updateMany
      .mockResolvedValueOnce({ count: 0 } as any)   // reaper
      .mockResolvedValueOnce({ count: 1 } as any);  // claim won
    mockedPrisma.emailQueue.findMany.mockResolvedValue([job('j2')]);
    mockedPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockedPrisma));

    await cronCallback!();

    expect(mockedSendEmail).toHaveBeenCalledTimes(1);
    expect(mockedSendEmail.mock.calls[0]![0].to).toBe('a@b.c');
  });
});
