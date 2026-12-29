import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import * as logger from '../../utils/logger';

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

jest.mock('../../services/emailService', () => ({
  sendEmail: jest.fn().mockResolvedValue({ success: true }),
}));

import { prisma } from '../../prisma';
import { initI18n } from '../../i18n';
import { runExpiryWarningSweep, parseWarningDays, EXPIRY_WARNING_DAYS } from '../../services/expiryNotifier';
import { sendEmail } from '../../services/emailService';

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;
const sendEmailMock = sendEmail as jest.Mock;

beforeAll(async () => {
  // Real locale files so subject assertions exercise the email.json keys.
  await initI18n();
});

const DAY = 86_400_000;
const NOW = new Date('2026-06-15T12:00:00Z');
const at = (daysAhead: number) => new Date(NOW.getTime() + daysAhead * DAY);

interface TenantOver { id?: number; slug?: string; name?: string; status?: string; accessUntil?: Date | null }
const tenant = (over: TenantOver = {}) => ({
  id: 1, publicId: '11111111-1111-4111-8111-111111111111', slug: 'a',
  name: 'Tenant A', status: 'ACTIVE', accessUntil: at(7), ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockedPrisma.tenant.findMany.mockResolvedValue([] as never);
  mockedPrisma.user.findMany.mockResolvedValue([{ email: 'owner@a.test' }] as never);
  mockedPrisma.platformAuditLog.create.mockResolvedValue({} as never);
});

describe('parseWarningDays / EXPIRY_WARNING_DAYS', () => {
  it('defaults to 7,3,1 when the env var is unset', () => {
    expect(process.env.EXPIRY_WARNING_DAYS).toBeUndefined();
    expect(EXPIRY_WARNING_DAYS).toEqual([7, 3, 1]);
  });

  it('parses a custom single-day list', () => {
    expect(parseWarningDays('5')).toEqual([5]);
  });

  it('ignores garbage, zero and negative entries safely', () => {
    expect(parseWarningDays('abc,3,x,7,-2,0')).toEqual([7, 3]);
    expect(parseWarningDays(',,,')).toEqual([]);
    expect(parseWarningDays('7,7')).toEqual([7]); // deduped
  });
});

describe('runExpiryWarningSweep — daysLeft math', () => {
  it('fires exactly at 7, 3 and 1 days left', async () => {
    mockedPrisma.tenant.findMany.mockResolvedValue([
      tenant({ id: 1, slug: 'a', name: 'A', accessUntil: at(7) }),
      tenant({ id: 2, slug: 'b', name: 'B', accessUntil: at(3) }),
      tenant({ id: 3, slug: 'c', name: 'C', accessUntil: at(1) }),
    ] as never);
    await runExpiryWarningSweep(NOW);
    expect(sendEmailMock).toHaveBeenCalledTimes(3);
    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledTimes(3);
  });

  it('does not fire at 6, 2, 0 or negative days left', async () => {
    mockedPrisma.tenant.findMany.mockResolvedValue([
      tenant({ accessUntil: at(6) }),
      tenant({ accessUntil: at(2) }),
      tenant({ accessUntil: at(0) }), // boundary: expires this instant
      tenant({ accessUntil: at(-5) }), // already expired
    ] as never);
    await runExpiryWarningSweep(NOW);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(mockedPrisma.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('never fires for a null accessUntil', async () => {
    mockedPrisma.tenant.findMany.mockResolvedValue([tenant({ accessUntil: null })] as never);
    await runExpiryWarningSweep(NOW);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(mockedPrisma.user.findMany).not.toHaveBeenCalled();
  });

  it('skips DISABLED tenants entirely (no owner lookup, no email, no audit)', async () => {
    mockedPrisma.tenant.findMany.mockResolvedValue([tenant({ status: 'DISABLED', accessUntil: at(7) })] as never);
    await runExpiryWarningSweep(NOW);
    expect(mockedPrisma.user.findMany).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(mockedPrisma.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('skips expired tenants entirely', async () => {
    mockedPrisma.tenant.findMany.mockResolvedValue([tenant({ accessUntil: at(-1) })] as never);
    await runExpiryWarningSweep(NOW);
    expect(mockedPrisma.user.findMany).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe('runExpiryWarningSweep — email + audit per firing tenant', () => {
  it('emails the owner-role user with an email address and audits once', async () => {
    mockedPrisma.tenant.findMany.mockResolvedValue([tenant({ id: 42, slug: 'gastro', name: 'Gastro GmbH', accessUntil: at(7) })] as never);
    mockedPrisma.user.findMany.mockResolvedValue([{ email: 'chef@gastro.test' }, { email: null }] as never);
    await runExpiryWarningSweep(NOW);

    expect(mockedPrisma.user.findMany).toHaveBeenCalledWith({
      where: { tenantId: 42, role: { in: ['ADMIN', 'Admin'] } },
      select: { email: true },
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock.mock.calls[0][0].to).toBe('chef@gastro.test');
    expect(sendEmailMock.mock.calls[0][0].subject).toContain('Gastro GmbH');
    expect(sendEmailMock.mock.calls[0][0].subject).toContain('7');
    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledTimes(1);
    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'EXPIRY_WARNING_SENT',
        tenantId: 42,
        detail: '7',
      }),
    });
  });

  it('skips a tenant already warned within the last 24h (boot sweep dedup)', async () => {
    mockedPrisma.tenant.findMany.mockResolvedValue([tenant({ id: 42, slug: 'gastro', name: 'Gastro GmbH', accessUntil: at(7) })] as never);
    mockedPrisma.platformAuditLog.findFirst.mockResolvedValue({ id: 1 } as never);

    await runExpiryWarningSweep(NOW);

    expect(mockedPrisma.platformAuditLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ action: 'EXPIRY_WARNING_SENT', tenantId: 42 }),
      }),
    );
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(mockedPrisma.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('owner without email → no send, one warn, no audit', async () => {
    const warnSpy = jest.spyOn(logger, 'logWarn').mockImplementation(() => {});
    mockedPrisma.tenant.findMany.mockResolvedValue([tenant({ accessUntil: at(7) })] as never);
    mockedPrisma.user.findMany.mockResolvedValue([{ email: null }] as never);
    await runExpiryWarningSweep(NOW);

    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(mockedPrisma.platformAuditLog.create).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it('no owner-role user at all → no send + warn', async () => {
    const warnSpy = jest.spyOn(logger, 'logWarn').mockImplementation(() => {});
    mockedPrisma.tenant.findMany.mockResolvedValue([tenant({ accessUntil: at(3) })] as never);
    mockedPrisma.user.findMany.mockResolvedValue([] as never);
    await runExpiryWarningSweep(NOW);

    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});
