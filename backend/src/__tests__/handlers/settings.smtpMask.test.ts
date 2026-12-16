import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { settingsRouter } from '../../handlers/settings';
import { prisma } from '../../prisma';

// SMTP mask guard: GET masks the SMTP password (********); the frontend PUTs the
// whole settings object back, so a mask value must mean "keep the stored
// password" — never persist the mask string as the real password.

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

// settings.ts imports the login-mode mapper from handlers/users.ts, whose
// module-load validateJwtSecret() otherwise crashes this suite (same harness
// as settings.test.ts).
jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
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
  defaultTaxRate: null,
  emailSmtpHost: 'smtp.example.com',
  emailSmtpPort: 587,
  emailSmtpUser: 'user',
  emailSmtpPassword: 'real-secret',
  emailFromAddress: 'from@example.com',
  emailFromName: 'Sender',
  emailSmtpSecure: false,
  emailEnabled: false,
  autoEmailReceipts: false,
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

describe('PUT /api/settings — SMTP password mask guard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPrisma.settings.findUnique.mockResolvedValue(existingSettings as any);
    mockedPrisma.settings.update.mockResolvedValue(existingSettings as any);
  });

  it('keeps the stored password when the PUT carries the GET mask back', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ email: { smtpPassword: '********' } });

    expect(res.status).toBe(200);
    expect(mockedPrisma.settings.update).toHaveBeenCalledTimes(1);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.emailSmtpPassword).toBe('real-secret');
  });

  it('still persists a genuinely new password', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ email: { smtpPassword: 'brand-new-secret' } });

    expect(res.status).toBe(200);
    const data = mockedPrisma.settings.update.mock.calls[0][0].data;
    expect(data.emailSmtpPassword).toBe('brand-new-secret');
  });

  it('GET masks the stored password, never returns it', async () => {
    const res = await request(app).get('/api/settings');

    expect(res.status).toBe(200);
    expect(res.body.email.smtpPassword).toBe('********');
  });
});
