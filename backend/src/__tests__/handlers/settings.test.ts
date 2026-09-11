import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { settingsRouter } from '../../handlers/settings';
import { prisma } from '../../prisma';

// Handlers are tested through a minimal express app: auth middlewares are
// stubbed to pass-through (also avoids auth.ts's JWT_SECRET load-time check)
// and req.t returns the key so assertions match i18n keys directly.
jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  },
}));

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string, _opts?: any) => key;
  // tenancy: settings handler reads the request tenant (single-tenant = 1)
  (req as any).tenantId = 1;
  next();
});
app.use('/api/settings', settingsRouter);

const existingSettings = {
  id: 1,
  taxMode: 'exclusive',
  autoStartTime: '06:00',
  businessDayEndHour: '06:00',
  autoCloseEnabled: false,
  lastManualClose: null,
  defaultTaxRateId: null,
  receiptPrefix: 'R',
  receiptNumberLength: 6,
  receiptStartNumber: 1,
  receiptSequenceYear: false,
  receiptCurrentYear: 2026,
  receiptCurrentNumber: 7,
  invoicePrefix: 'F',
  invoiceNumberLength: 4,
  invoiceStartNumber: 1,
  invoiceSequenceYear: true,
  invoiceCurrentYear: 2026,
  invoiceCurrentNumber: 2,
  invoicePaymentTermsDays: 30,
};

describe('PUT /api/settings — fiscal counter monotonicity (item 10)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPrisma.settings.findUnique.mockResolvedValue(existingSettings as any);
  });

  it('rejects a receiptCurrentNumber decrease with 409', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ receipt: { prefix: 'R', numberLength: 6, startNumber: 1, currentNumber: 3 } });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('receiptCounterCannotDecrease');
    // The settings row must not have been touched.
    expect(mockedPrisma.settings.update).not.toHaveBeenCalled();
  });

  it('rejects an invoiceCurrentNumber decrease with 409', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ invoice: { prefix: 'F', numberLength: 4, startNumber: 1, paymentTermsDays: 30, currentNumber: 1 } });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('invoiceCounterCannotDecrease');
    expect(mockedPrisma.settings.update).not.toHaveBeenCalled();
  });

  it('allows an equal or higher counter value through', async () => {
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);

    const res = await request(app)
      .put('/api/settings')
      .send({ receipt: { prefix: 'R', numberLength: 6, startNumber: 1, currentNumber: 7 } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledTimes(1);
  });
});
