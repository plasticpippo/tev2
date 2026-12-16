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

// settings.ts imports the login-mode mapper from handlers/users.ts, whose
// module-load validateJwtSecret() otherwise crashes this suite (pre-existing
// since the users.ts import landed — fail-soft like the other suites do).
jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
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
  tabsEnabled: true,
  tablesEnabled: true,
  invoicesEnabled: true,
  customersEnabled: true,
  inventoryEnabled: true,
  staffLoginMode: 'PASSWORD',
  ownerTokenDays: 1,
  passwordMinLength: 12,
  passwordRequireDigit: false,
  passwordRequireUppercase: false,
  passwordRequireSymbol: false,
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

describe('PUT /api/settings — feature toggles', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPrisma.settings.findUnique.mockResolvedValue(existingSettings as any);
  });

  it('persists features.tabs=false and features.tables=false', async () => {
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);

    const res = await request(app)
      .put('/api/settings')
      .send({ features: { tabs: false, tables: false } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledTimes(1);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.tabsEnabled).toBe(false);
    expect(data.tablesEnabled).toBe(false);
  });

  it('leaves toggles untouched when features is absent from the payload', async () => {
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);

    const res = await request(app)
      .put('/api/settings')
      .send({ receipt: { prefix: 'R', numberLength: 6, startNumber: 1, currentNumber: 7 } });

    expect(res.status).toBe(200);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.tabsEnabled).toBe(true); // existingSettings.tabsEnabled (regenerated client default true)
    expect(data.tablesEnabled).toBe(true);
  });

  it('persists features.invoices=false', async () => {
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);

    const res = await request(app)
      .put('/api/settings')
      .send({ features: { invoices: false } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledTimes(1);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.invoicesEnabled).toBe(false);
  });

  it('persists features.customers=false', async () => {
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);

    const res = await request(app)
      .put('/api/settings')
      .send({ features: { customers: false } });

    expect(res.status).toBe(200);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.customersEnabled).toBe(false);
  });

  it('GET returns features with true defaults when columns are unset (legacy row)', async () => {
    mockedPrisma.settings.findUnique.mockResolvedValue({ ...existingSettings, tabsEnabled: null, tablesEnabled: null } as any);

    const res = await request(app).get('/api/settings');

    expect(res.status).toBe(200);
    expect(res.body.features).toEqual({ tabs: true, tables: true, invoices: true, customers: true, inventory: true });
  });

  it('persists features.inventory=false', async () => {
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);

    const res = await request(app)
      .put('/api/settings')
      .send({ features: { inventory: false } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledTimes(1);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.inventoryEnabled).toBe(false);
  });
});

// Manager-unlock tap-to-login: USER_LIST / USER_LIST_PIN are valid tenant
// settings again (2026-11-26 owner decision, design option A).
describe('PUT /api/settings — staff login modes accept all 4 values', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPrisma.settings.findUnique.mockResolvedValue(existingSettings as any);
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);
  });

  it.each(['PASSWORD', 'PIN', 'USER_LIST', 'USER_LIST_PIN'])('accepts %s', async (mode) => {
    const res = await request(app)
      .put('/api/settings')
      .send({ login: { staffLoginMode: mode } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ staffLoginMode: mode }) })
    );
  });

  it('still rejects unknown values with 400', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ login: { staffLoginMode: 'SOMETHING_ELSE' } });

    expect(res.status).toBe(400);
    expect(mockedPrisma.settings.update).not.toHaveBeenCalled();
  });
});

// C14: the business name prints on receipts/invoices — capped at 100 like the
// customer form's name.
describe('PUT /api/settings — business name clamp', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPrisma.settings.findUnique.mockResolvedValue(existingSettings as any);
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);
  });

  it('400 when business.name exceeds 100 chars', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ business: { name: 'x'.repeat(101) } });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:settings.businessNameTooLong');
    expect(mockedPrisma.settings.update).not.toHaveBeenCalled();
  });

  it('accepts a 100-char business name', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ business: { name: 'x'.repeat(100) } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledTimes(1);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.businessName).toBe('x'.repeat(100));
  });

  it('ignores other business fields (no clamp needed ≤191 columns)', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ business: { address: 'Via Roma 1' } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledTimes(1);
  });
});

// C15: "Last close time" must come from the latest dailyClosings row, not from
// the scheduler's in-memory variable that resets on every backend restart.
describe('GET /api/settings/business-day-status — lastCloseTime source', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reports the latest closing row as lastCloseTime', async () => {
    mockedPrisma.dailyClosing.findFirst.mockResolvedValue({
      closedAt: new Date('2026-12-15T05:00:00.000Z'),
    } as any);

    const res = await request(app).get('/api/settings/business-day-status');

    expect(res.status).toBe(200);
    expect(mockedPrisma.dailyClosing.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { closedAt: 'desc' } })
    );
    expect(res.body.scheduler.lastCloseTime).toBe('2026-12-15T05:00:00.000Z');
  });

  it('falls back to null when no closing exists', async () => {
    mockedPrisma.dailyClosing.findFirst.mockResolvedValue(null as any);

    const res = await request(app).get('/api/settings/business-day-status');

    expect(res.status).toBe(200);
    expect(res.body.scheduler.lastCloseTime).toBeNull();
  });
});
