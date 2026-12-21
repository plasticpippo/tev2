import request from 'supertest';
import express from 'express';
import { buildSalesCsv, RawSalesRow } from '../../services/salesExport';

// Handler-level suite for GET /api/analytics/export/sales: CSV shape (BOM, ';',
// comma decimals, CRLF, exact column order), escaping + injection guard (pure
// buildSalesCsv), the 50k row cap, auth chain, date validation, voids included,
// and the cache BYPASS (no X-Cache header on this route).

let mockCurrentUser: { id: number; publicId: string; username: string; role: string } = {
  id: 5,
  publicId: 'user-5',
  username: 'admin',
  role: 'ADMIN',
};

// Auth stub mirrors the real middleware's contract: no token → 401; the REAL
// requireAdmin (not mocked) then 403s non-admin roles.
jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: any, res: any, next: any) => {
    if (!req.headers.authorization) {
      return res.status(401).json({ error: 'No token provided' });
    }
    req.user = mockCurrentUser ? { ...mockCurrentUser } : undefined;
    req.tenant = { publicId: 'tenant-aaa' };
    next();
  },
}));

// Only for the cross-tenant-slug test (real tenantMiddleware mounted below).
jest.mock('../../services/tenantService', () => ({
  getTenantBySlug: jest.fn(),
  isTenantBlocked: jest.fn(() => false),
}));

jest.mock('../../db', () => ({
  db: {
    settings: { findFirst: jest.fn() },
    transaction: { count: jest.fn(), findMany: jest.fn() },
  },
}));

jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
}));

const loadApp = () => {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { analyticsRouter } = require('../../handlers/analytics') as typeof import('../../handlers/analytics');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const dbMock = require('../../db') as { db: { settings: { findFirst: jest.Mock }; transaction: { count: jest.Mock; findMany: jest.Mock } } };
  const app = express();
  app.use((req: any, _res, next) => {
    req.t = (key: string) => key;
    req.correlationId = 'test';
    next();
  });
  app.use('/api/analytics', analyticsRouter);
  return { app, db: dbMock.db };
};

const loadTenantApp = () => {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { analyticsRouter } = require('../../handlers/analytics');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { tenantMiddleware } = require('../../middleware/tenant') as typeof import('../../middleware/tenant');
  const app = express();
  app.use((req: any, _res, next) => {
    req.t = (key: string) => key;
    req.correlationId = 'test';
    next();
  });
  app.use(tenantMiddleware);
  app.use('/api/analytics', analyticsRouter);
  return app;
};

// Prisma-shaped transaction row (Decimal-like objects for money fields).
const txRow = (over: Record<string, unknown> = {}) => ({
  createdAt: new Date('2026-04-02T13:45:00'),
  status: 'completed',
  paymentMethod: 'card',
  subtotal: { value: '10.00' },
  tax: { value: '2.20' },
  tip: { value: '1.00' },
  total: { value: '13.20' },
  userName: 'Alice',
  tillId: 3,
  tillName: 'Bar',
  voidReason: null,
  receipts: [{ receiptNumber: '000123', customerSnapshot: { name: 'Mario Rossi' } }],
  ...over,
});

const csvRow = (over: Partial<RawSalesRow> = {}): RawSalesRow => ({
  date: '2026-04-02',
  receiptNumber: '',
  status: 'completed',
  paymentMethod: 'cash',
  subtotal: 0,
  tax: 0,
  tip: 0,
  total: 0,
  staffName: '',
  tillId: '1',
  tillName: '',
  customerName: '',
  voidReason: '',
  ...over,
});

const HEADER_EN = 'Date;Receipt No.;Status;Payment Method;Subtotal;Tax;Tip;Total;Staff;Till ID;Till;Customer;Void Reason';

describe('GET /api/analytics/export/sales', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { id: 5, publicId: 'user-5', username: 'admin', role: 'ADMIN' };
  });

  describe('happy path', () => {
    it('returns CSV with BOM, ; separator, comma decimals, exact column order, CRLF', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue(null);
      db.transaction.count.mockResolvedValue(1);
      db.transaction.findMany.mockResolvedValue([txRow()]);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-30')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv; charset=utf-8/);
      expect(res.headers['content-disposition']).toBe('attachment; filename="assopos-sales-2026-04-01_2026-04-30.csv"');
      // Cache bypass: this route must never be served from / marked by the
      // analytics TTL cache.
      expect(res.headers['x-cache']).toBeUndefined();
      expect(res.text.startsWith('\ufeff')).toBe(true);
      expect(res.text).toContain(HEADER_EN);
      expect(res.text).toContain('2026-04-02;000123;completata;Card;10,00;2,20;1,00;13,20;Alice;3;Bar;Mario Rossi;');
      expect(res.text.includes('\r\n')).toBe(true);
      // no bare-LF line endings anywhere
      expect(res.text.replace(/\r\n/g, '')).not.toContain('\n');
    });

    it('uses the business-day window from settings (autoStartTime passed through)', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue({ autoStartTime: '05:00', businessDayEndHour: null });
      db.transaction.count.mockResolvedValue(0);
      db.transaction.findMany.mockResolvedValue([]);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-01')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(200);
      const where = db.transaction.findMany.mock.calls[0][0].where;
      expect(where.createdAt.gte).toBeInstanceOf(Date);
      expect(where.createdAt.gte.getHours()).toBe(5);
    });

    it('localizes the header row with lang=it', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue(null);
      db.transaction.count.mockResolvedValue(0);
      db.transaction.findMany.mockResolvedValue([]);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-02&lang=it')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(200);
      expect(res.text).toContain('Data (giornata lavorativa);N. Ricevuta;Stato;Metodo di Pagamento;Subtotale;IVA;Mancia;Totale;Operatore;ID Cassa;Cassa;Cliente;Motivo Annullamento');
    });

    it('includes voided transactions with their reason and no receipt cells', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue(null);
      db.transaction.count.mockResolvedValue(1);
      db.transaction.findMany.mockResolvedValue([
        txRow({ status: 'voided', voidReason: 'customer left', receipts: null }),
      ]);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-30')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(200);
      expect(res.text).toContain('2026-04-02;;annullata;Card;10,00;2,20;1,00;13,20;Alice;3;Bar;;customer left');
      // Voids must NOT be filtered out of the query.
      const arg = db.transaction.findMany.mock.calls[0][0];
      expect(arg.where).not.toHaveProperty('status');
    });
  });

  describe('CSV escaping and injection guard (buildSalesCsv)', () => {
    it('quotes fields containing ; " or newlines, doubling inner quotes', () => {
      const csv = buildSalesCsv([csvRow({ staffName: 'Ann; "Bob"\nSmith' })]);
      expect(csv).toContain('"Ann; ""Bob""\nSmith"');
    });

    it('prefixes formula-triggering first chars with an apostrophe', () => {
      const csv = buildSalesCsv([
        csvRow({ customerName: '=SUM(A1)' }),
        csvRow({ staffName: '+ cmd' }),
        csvRow({ tillName: '@evil' }),
        csvRow({ voidReason: '-1;DROP' }),
      ]);
      expect(csv).toContain("'=SUM(A1)");
      expect(csv).toContain("'+ cmd");
      expect(csv).toContain("'@evil");
      expect(csv).toContain("'-1;DROP");
    });

    it('never guards money columns (negative totals are legitimate data)', () => {
      const csv = buildSalesCsv([csvRow({ subtotal: -5, tax: 0, tip: 0, total: -5 })]);
      expect(csv).toContain(';-5,00;0,00;0,00;-5,00;');
    });
  });

  describe('row cap', () => {
    it('400s with the tooLarge hint past 50,000 rows', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue(null);
      db.transaction.count.mockResolvedValue(50001);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-30')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('errors:analytics.exportTooLarge');
      expect(db.transaction.findMany).not.toHaveBeenCalled();
    });

    it('allows exactly 50,000 rows', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue(null);
      db.transaction.count.mockResolvedValue(50000);
      db.transaction.findMany.mockResolvedValue([]);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-30')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(200);
    });
  });

  describe('date validation', () => {
    it.each([
      ['missing params', '/api/analytics/export/sales'],
      ['missing to', '/api/analytics/export/sales?from=2026-04-01'],
      ['malformed', '/api/analytics/export/sales?from=garbage&to=2026-04-30'],
      ['reversed', '/api/analytics/export/sales?from=2026-04-30&to=2026-04-01'],
      ['range over 366 days', '/api/analytics/export/sales?from=2025-01-01&to=2026-01-03'],
    ])('400s on %s', async (_name, url) => {
      const { app, db } = loadApp();
      const res = await request(app).get(url).set('Authorization', 'Bearer x');
      expect(res.status).toBe(400);
      expect(db.transaction.count).not.toHaveBeenCalled();
    });

    it('allows exactly 366 days', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue(null);
      db.transaction.count.mockResolvedValue(0);
      db.transaction.findMany.mockResolvedValue([]);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2025-01-01&to=2026-01-01')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(200);
    });
  });

  describe('auth', () => {
    it('401s unauthenticated', async () => {
      const { app } = loadApp();
      const res = await request(app).get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-02');
      expect(res.status).toBe(401);
    });

    it('403s non-admin via the real requireAdmin', async () => {
      const { app } = loadApp();
      mockCurrentUser = { id: 9, publicId: 'user-9', username: 'cashier', role: 'CASHIER' };
      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-02')
        .set('Authorization', 'Bearer x');
      expect(res.status).toBe(403);
    });

    it('404-masks an unknown tenant slug (real tenant middleware, cloud mode)', async () => {
      const prev = process.env.CLOUD_MODE;
      process.env.CLOUD_MODE = '1';
      try {
        const app = loadTenantApp();
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const tenantService = require('../../services/tenantService');
        tenantService.getTenantBySlug.mockResolvedValue(null);

        const res = await request(app)
          .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-02')
          .set('Authorization', 'Bearer x')
          .set('x-tenant-slug', 'does-not-exist');

        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Unknown tenant');
      } finally {
        if (prev === undefined) delete process.env.CLOUD_MODE;
        else process.env.CLOUD_MODE = prev;
      }
    });
  });

  describe('display normalization (bug 023)', () => {
    it('folds stored payment-method casings into one pivot label (CASH → Cash)', async () => {
      const { app, db } = loadApp();
      db.settings.findFirst.mockResolvedValue(null);
      db.transaction.count.mockResolvedValue(1);
      db.transaction.findMany.mockResolvedValue([txRow({ paymentMethod: 'CASH' })]);

      const res = await request(app)
        .get('/api/analytics/export/sales?from=2026-04-01&to=2026-04-30')
        .set('Authorization', 'Bearer x');

      expect(res.status).toBe(200);
      expect(res.text).toContain('completata;Cash;');
    });

    it('renders an em dash for till-less legacy rows instead of a blank Cassa', () => {
      const csv = buildSalesCsv([csvRow({ tillId: '0', tillName: '' })]);
      expect(csv).toContain(';0;—;');
    });

    it('maps statuses to Italian labels (completed → completata, voided → annullata)', () => {
      const csv = buildSalesCsv([csvRow({ status: 'completed' }), csvRow({ status: 'voided' })]);
      expect(csv).toContain(';completata;');
      expect(csv).toContain(';annullata;');
    });

    it('dates the Data header as the business day', () => {
      const csv = buildSalesCsv([], 'it');
      expect(csv).toContain('Data (giornata lavorativa);N. Ricevuta');
    });
  });
});
