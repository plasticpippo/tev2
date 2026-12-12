/**
 * Retention sweep: window selection (env-driven), reactivation race handled at
 * the eraseTenantData layer, per-tenant failure isolation.
 */
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../../prisma';

jest.mock('../../prisma', () => ({ prisma: mockDeep<PrismaClient>() }));
const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

jest.mock('../../services/erasureService', () => ({
  eraseTenantData: jest.fn(),
}));
import { eraseTenantData } from '../../services/erasureService';
const eraseMock = eraseTenantData as jest.Mock;

import { runSweepTick, parseRetentionDays, DEFAULT_RETENTION_DAYS } from '../../services/erasureSweep';

const prevRetention = process.env.TENANT_RETENTION_DAYS;

afterAll(() => {
  if (prevRetention === undefined) delete process.env.TENANT_RETENTION_DAYS;
  else process.env.TENANT_RETENTION_DAYS = prevRetention;
});

describe('parseRetentionDays (TENANT_RETENTION_DAYS env)', () => {
  it('defaults to 90 when unset or garbage', () => {
    expect(parseRetentionDays(undefined)).toBe(DEFAULT_RETENTION_DAYS);
    expect(parseRetentionDays('')).toBe(90);
    expect(parseRetentionDays('not-a-number')).toBe(90);
    expect(parseRetentionDays('-5')).toBe(90);
    expect(DEFAULT_RETENTION_DAYS).toBe(90);
  });

  it('honors a custom window', () => {
    expect(parseRetentionDays('30')).toBe(30);
    expect(parseRetentionDays('7')).toBe(7);
  });
});

describe('runSweepTick', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    eraseMock.mockResolvedValue(true);
    (mockedPrisma.tenant as any).findMany.mockResolvedValue([]);
  });

  it('erases only ARCHIVED tenants past the window (where clause carries the cutoff)', async () => {
    process.env.TENANT_RETENTION_DAYS = '90';
    const before = Date.now();
    await runSweepTick();

    const call = (mockedPrisma.tenant as any).findMany.mock.calls[0][0];
    expect(call.where.status).toBe('ARCHIVED');
    const cutoff = call.where.archivedAt.lt as Date;
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - 90 * 86_400_000 - 1000);
    expect(cutoff.getTime()).toBeLessThanOrEqual(Date.now() - 90 * 86_400_000);
  });

  it('passes each selected tenant through eraseTenantData with the retention window', async () => {
    process.env.TENANT_RETENTION_DAYS = '30';
    (mockedPrisma.tenant as any).findMany.mockResolvedValue([{ id: 7 }, { id: 9 }]);

    const erased = await runSweepTick();

    expect(erased).toBe(2);
    expect(eraseMock).toHaveBeenCalledTimes(2);
    expect(eraseMock).toHaveBeenCalledWith(7, 30);
    expect(eraseMock).toHaveBeenCalledWith(9, 30);
  });

  it('a reactivated tenant is not swept (status recheck → erase returns false, not counted)', async () => {
    process.env.TENANT_RETENTION_DAYS = '90';
    (mockedPrisma.tenant as any).findMany.mockResolvedValue([{ id: 7 }]);
    // eraseTenantData's in-txn recheck found the tenant back to ACTIVE.
    eraseMock.mockResolvedValue(false);

    expect(await runSweepTick()).toBe(0);
    expect(eraseMock).toHaveBeenCalledWith(7, 90);
  });

  it('one tenant failing does not block the others', async () => {
    process.env.TENANT_RETENTION_DAYS = '90';
    (mockedPrisma.tenant as any).findMany.mockResolvedValue([{ id: 7 }, { id: 9 }]);
    eraseMock.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(true);

    expect(await runSweepTick()).toBe(1);
    expect(eraseMock).toHaveBeenCalledTimes(2);
  });

  it('custom env window changes the cutoff', async () => {
    process.env.TENANT_RETENTION_DAYS = '7';
    await runSweepTick();
    const call = (mockedPrisma.tenant as any).findMany.mock.calls[0][0];
    expect((Date.now() as number) - (call.where.archivedAt.lt as Date).getTime())
      .toBeLessThanOrEqual(7 * 86_400_000 + 1000);
  });
});
