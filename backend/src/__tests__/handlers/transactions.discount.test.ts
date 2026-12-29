// Discount residual cent (audit 13): per-line rounding of discountFactor used
// to leave Σlines ≠ subtotal − discount (3 × €10.00 @ 20% inclusive with a
// €0.05 discount stored a 29.94 total for 29.95 paid). The allocation fix
// makes the stored split sum exactly. Also covers the tab settlement guard
// (audit 15): a payment with activeTabId decrements the paid lines from the
// tab and deletes it only when nothing remains (split parts keep it open).
// Money math runs for real — only Prisma, auth, cost calculation and logger
// are mocked (same pattern as transactions.void.tableCheck.test.ts).
import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { transactionsRouter } from '../../handlers/transactions';
import { db } from '../../db';

jest.mock('../../db', () => ({
  db: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  },
}));

jest.mock('../../middleware/authorization', () => ({
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../../services/tenantContext', () => ({
  getTenantContext: () => 1,
}));

jest.mock('../../utils/logger', () => ({
  logInfo: jest.fn(),
  logWarn: jest.fn(),
  logError: jest.fn(),
  logDebug: jest.fn(),
  logPaymentEvent: jest.fn(),
}));

jest.mock('../../services/costCalculationService', () => ({
  calculateTransactionCost: jest.fn().mockResolvedValue({ items: [], totalCost: null, hasAllCosts: false }),
}));

jest.mock('../../services/pdfService', () => ({
  deletePDFFromStorage: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../services/paymentModalReceiptService', () => ({
  createReceiptFromPayment: jest.fn(),
}));

const mockedDb = db as unknown as DeepMockProxy<PrismaClient>;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/transactions', transactionsRouter);

// 3 × €10.00 @ 20% inclusive. Client sends the UNDISCOUNTED per-line split:
// taxable round(10/1.2)=8.33 ×3 = 24.99, tax 1.67 ×3 = 5.01.
const makeBody = (overrides: Record<string, unknown> = {}) => ({
  items: [1, 2, 3].map(n => ({
    id: `line-${n}`,
    productId: 1,
    variantId: 1,
    name: `Beer ${n}`,
    price: 10,
    quantity: 1,
    effectiveTaxRate: 0.2,
  })),
  subtotal: 24.99,
  tax: 5.01,
  tip: 0,
  paymentMethod: 'cash',
  discount: 0.05,
  discountReason: 'rounding test',
  tillId: 1,
  tillName: 'Main',
  idempotencyKey: 'discount-test-1',
  ...overrides,
});

const makeProduct = () => ({
  id: 1,
  name: 'Beer',
  categoryId: 1,
  tenantId: 1,
  category: { id: 1, name: 'Drinks' },
  variants: [{ id: 1, name: 'Pint', price: 10, stockConsumption: [] }],
});

const createdTx = {
  id: 42,
  subtotal: 24.97,
  tax: 4.98,
  tip: 0,
  total: 29.95,
  discount: 0.05,
  status: 'completed',
  createdAt: new Date('2026-12-29T10:00:00Z'),
};

const pay = (body: Record<string, unknown>) =>
  request(app).post('/api/transactions/process-payment').send(body);

describe('POST /api/transactions/process-payment — discount split (audit 13)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.$transaction.mockImplementation((async (fn: (tx: PrismaClient) => unknown) =>
      fn(mockedDb as unknown as PrismaClient)) as never);
    mockedDb.settings.findFirst.mockResolvedValue({ taxMode: 'inclusive' } as any);
    mockedDb.till.findUnique.mockResolvedValue({ id: 1, name: 'Main' } as any);
    mockedDb.transaction.findFirst.mockResolvedValue(null);
    mockedDb.product.findUnique.mockResolvedValue(makeProduct() as any);
    mockedDb.orderSession.findFirst.mockResolvedValue(null);
    mockedDb.transaction.create.mockResolvedValue(createdTx as any);
    mockedDb.tableCheck.findUnique.mockResolvedValue(null);
    mockedDb.tab.findUnique.mockResolvedValue(null);
  });

  it('allocates the paid lines so stored split sums to paid total (29.95, no residual cent)', async () => {
    const res = await pay(makeBody());

    expect(res.status).toBe(201);
    expect(mockedDb.transaction.create).toHaveBeenCalledTimes(1);
    const data = mockedDb.transaction.create.mock.calls[0][0].data;
    // Stored discount is what the client asked for.
    expect(data.discount).toBe(0.05);
    // Σlines (subtotal + tax, the allocated paid split) sums EXACTLY to
    // preDiscountLinesTotal − discount = 30.00 − 0.05 = 29.95. The old
    // per-line rounding stored 24.96 + 4.98 = 29.94.
    expect(data.subtotal).toBe(24.97);
    expect(data.tax).toBe(4.98);
    expect(Number(data.subtotal) + Number(data.tax)).toBe(29.95);
    // total = subtotal + tax + tip, exact.
    expect(data.total).toBe(29.95);
    // Each stored line carries the server-computed factor for the documents.
    const storedItems = data.items as Array<{ discountFactor?: number }>;
    expect(storedItems).toHaveLength(3);
    for (const item of storedItems) {
      expect(item.discountFactor).toBeCloseTo(1 - 0.05 / 30, 10);
    }
  });

  it('discount wiping the whole order stays complimentary with a zero split', async () => {
    await pay(makeBody({ discount: 30, idempotencyKey: 'discount-test-2' }));

    const data = mockedDb.transaction.create.mock.calls[0][0].data;
    expect(data.subtotal).toBe(0);
    expect(data.tax).toBe(0);
    expect(data.total).toBe(0);
    expect(data.status).toBe('complimentary');
  });

  it('no discount keeps the undiscounted per-line split', async () => {
    await pay(makeBody({ discount: undefined, discountReason: undefined, idempotencyKey: 'discount-test-3' }));

    const data = mockedDb.transaction.create.mock.calls[0][0].data;
    expect(data.subtotal).toBe(24.99);
    expect(data.tax).toBe(5.01);
    expect(data.total).toBe(30);
    expect(data.discount).toBe(0);
  });
});

describe('POST /api/transactions/process-payment — tab delete guard (audit 15)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.$transaction.mockImplementation((async (fn: (tx: PrismaClient) => unknown) =>
      fn(mockedDb as unknown as PrismaClient)) as never);
    mockedDb.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedDb.till.findUnique.mockResolvedValue({ id: 1, name: 'Main' } as any);
    mockedDb.transaction.findFirst.mockResolvedValue(null);
    mockedDb.product.findUnique.mockResolvedValue({
      ...makeProduct(),
      variants: [{ id: 1, name: 'Pint', price: 10, stockConsumption: [] }],
    } as any);
    mockedDb.orderSession.findFirst.mockResolvedValue(null);
    mockedDb.transaction.create.mockResolvedValue(createdTx as any);
    mockedDb.tableCheck.findUnique.mockResolvedValue(null);
  });

  it('partial payment (split part) keeps the tab open with the decremented remainder', async () => {
    mockedDb.tab.findUnique.mockResolvedValue({
      id: 5,
      items: [1, 2, 3].map(n => ({
        id: `line-${n}`, productId: 1, variantId: 1, name: `Beer ${n}`, price: 10, quantity: 1,
      })),
    } as any);
    mockedDb.tab.update.mockResolvedValue({ id: 5 } as any);

    // Split part: only lines 1+2 are in this payment — the FE sends
    // activeTabId on EVERY process-payment incl. split parts, so a partial
    // payment must keep the tab open with the unpaid lines.
    const part = (n: number) => ({
      id: `line-${n}`, productId: 1, variantId: 1, name: `Beer ${n}`, price: 10, quantity: 1, effectiveTaxRate: 0.2,
    });
    const res = await pay(makeBody({ activeTabId: 5, subtotal: 20, tax: 0, items: [part(1), part(2)] }));

    expect(res.status).toBe(201);
    expect(mockedDb.tab.delete).not.toHaveBeenCalled();
    const updateCall = mockedDb.tab.update.mock.calls[0][0];
    expect(updateCall.where).toEqual({ id: 5 });
    expect(updateCall.data.items).toEqual([
      expect.objectContaining({ id: 'line-3', quantity: 1 }),
    ]);
  });

  it('deletes the tab when the payment covers its last items', async () => {
    mockedDb.tab.findUnique.mockResolvedValue({
      id: 5,
      items: [1, 2, 3].map(n => ({
        id: `line-${n}`, productId: 1, variantId: 1, name: `Beer ${n}`, price: 10, quantity: 1,
      })),
    } as any);
    mockedDb.tab.delete.mockResolvedValue({ id: 5 } as any);

    const res = await pay(makeBody({ activeTabId: 5, subtotal: 30, tax: 0 }));

    expect(res.status).toBe(201);
    expect(mockedDb.tab.delete).toHaveBeenCalledWith({ where: { id: 5 } });
    expect(mockedDb.tab.update).not.toHaveBeenCalled();
  });

  it('missing tab stays a no-op (payment still succeeds)', async () => {
    mockedDb.tab.findUnique.mockResolvedValue(null);

    const res = await pay(makeBody({ activeTabId: 5, subtotal: 30, tax: 0 }));

    expect(res.status).toBe(201);
    expect(mockedDb.tab.delete).not.toHaveBeenCalled();
  });
});
