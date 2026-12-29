import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { transactionsRouter } from '../../handlers/transactions';
import { db } from '../../db';
import { splitLineTax } from '../../services/receiptService';
import { calculateTransactionCost } from '../../services/costCalculationService';

// The paid-split tests below assert real money math — use the REAL splitLineTax
// (the module mock above replaces it for the void/margin suites).
const realSplitLineTax = jest.requireActual<typeof import('../../services/receiptService')>(
  '../../services/receiptService'
).splitLineTax;

jest.mock('../../db', () => ({
  db: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  },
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

jest.mock('../../services/receiptService', () => ({
  splitLineTax: jest.fn(),
}));

jest.mock('../../services/pdfService', () => ({
  deletePDFFromStorage: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../services/paymentModalReceiptService', () => ({
  createReceiptFromPayment: jest.fn(),
}));

jest.mock('../../services/costCalculationService', () => ({
  calculateTransactionCost: jest.fn(),
}));

const mockedDb = db as unknown as DeepMockProxy<PrismaClient>;

// Resolvable product for the core's fail-closed price/quantity checks;
// variant price must match the item's client price (10 in these tests).
const makeProduct = () => ({
  id: 1,
  name: 'Vodka',
  categoryId: 1,
  tenantId: 1,
  category: { id: 1, name: 'Bar' },
  variants: [{ id: 1, name: 'Shot', price: 10, stockConsumption: [] }],
});

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/transactions', transactionsRouter);

// A completed transaction with a one-line ledger snapshot
const consumedTransaction = {
  id: 7,
  tenantId: 1,
  status: 'completed',
  items: JSON.stringify([{ id: 'l1', productId: 1, variantId: 1, name: 'Vodka', quantity: 2, price: 5 }]),
  subtotal: 10, tax: 0, tip: 0, total: 10, discount: 0,
  totalCost: 4, grossMargin: 6, marginPercent: 60, costCalculatedAt: new Date(),
  voidedAt: null, voidReason: null, voidedBy: null,
  createdAt: new Date(),
};

const routeVoidTransaction = (
  statusOnRead: string,
  updateManyResult: { count: number },
) => {
  mockedDb.$transaction.mockImplementation((async (fn: (tx: PrismaClient) => unknown) =>
    fn(mockedDb as unknown as PrismaClient)) as never);
  mockedDb.transaction.findUnique.mockResolvedValue({
    ...consumedTransaction,
    status: statusOnRead,
  } as any);
  mockedDb.stockConsumptionLedger.findMany.mockResolvedValue([
    { stockItemId: 'si-1', stockItemName: 'Vodka', quantity: 2, transactionId: 7 },
  ] as any);
  mockedDb.stockItem.findUnique.mockResolvedValue({ id: 'si-1', name: 'Vodka' } as any);
  mockedDb.transaction.updateMany.mockResolvedValue(updateManyResult as any);
  mockedDb.transaction.findUniqueOrThrow.mockResolvedValue({
    ...consumedTransaction,
    status: 'voided',
  } as any);
  mockedDb.receipt.findFirst.mockResolvedValue(null);
  mockedDb.invoice.findFirst.mockResolvedValue(null);
};

describe('POST /api/transactions/:id/void — atomic status gate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('voids a consumed transaction via guarded updateMany', async () => {
    routeVoidTransaction('completed', { count: 1 });

    const res = await request(app).post('/api/transactions/7/void').send({ reason: 'mistake' });

    expect(res.status).toBe(200);
    // The flip must be status-gated, not id-only
    expect(mockedDb.transaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 7,
          status: { in: ['completed', 'complimentary'] },
        }),
      }),
    );
    expect(mockedDb.stockItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'si-1' },
        data: { quantity: { increment: 2 } },
      }),
    );
  });

  it('rejects an already-voided transaction with 409 (post-void read)', async () => {
    routeVoidTransaction('voided', { count: 0 });

    const res = await request(app).post('/api/transactions/7/void').send({ reason: 'again' });

    expect(res.status).toBe(409);
    expect(mockedDb.transaction.updateMany).not.toHaveBeenCalled();
    expect(mockedDb.stockItem.update).not.toHaveBeenCalled();
  });

  // Concurrent double-void: the stale pre-check read still says 'completed'
  // (READ COMMITTED), but the sibling request already flipped the status —
  // the guarded updateMany loses with count 0 and the void must abort
  // BEFORE restoring stock or writing audit records.
  it('aborts without restoring stock when the status flip loses the race', async () => {
    routeVoidTransaction('completed', { count: 0 });

    const res = await request(app).post('/api/transactions/7/void').send({ reason: 'race' });

    expect(res.status).toBe(409);
    expect(mockedDb.stockItem.update).not.toHaveBeenCalled();
    expect(mockedDb.stockAdjustment.create).not.toHaveBeenCalled();
    expect(mockedDb.transactionAuditLog.create).not.toHaveBeenCalled();
    expect(mockedDb.receipt.updateMany).not.toHaveBeenCalled();
  });

  // Voiding an invoiced sale must void the fiscal invoice too — otherwise the
  // sale disappears but the invoice stays live/issued (fiscal inconsistency).
  it('voids the linked issued invoice with the voidInvoice field set', async () => {
    routeVoidTransaction('completed', { count: 1 });
    mockedDb.invoice.findFirst.mockResolvedValue({
      id: 11,
      invoiceNumber: '2026/0001',
      pdfPath: 'invoices/2026-0001.pdf',
    } as any);

    const res = await request(app).post('/api/transactions/7/void').send({ reason: 'mistake' });

    expect(res.status).toBe(200);
    expect(mockedDb.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: 11, status: 'issued' },
      data: expect.objectContaining({
        status: 'voided',
        voidReason: 'mistake',
        pdfPath: null,
        pdfGeneratedAt: null,
        version: { increment: 1 },
      }),
    });
  });
});

// Stored grossMargin/marginPercent must use the PAID (discounted) subtotal —
// the same value stored in transaction.subtotal — not the undiscounted
// calculatedSubtotal. Otherwise every discounted sale gets an overstated
// margin: cost is real (undiscounted consumption) but the revenue leg uses
// pre-discount value.
describe('POST /api/transactions/process-payment — margin on paid subtotal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('stores grossMargin/marginPercent against the discounted paid subtotal', async () => {
    (mockedDb.$transaction as jest.Mock).mockImplementation(
      async (fn: (tx: unknown) => unknown) => fn(mockedDb),
    );
    mockedDb.settings.findFirst.mockResolvedValue({
      taxMode: 'none',
      allowReceiptFromPaymentModal: true,
    } as any);
    mockedDb.transaction.findFirst.mockResolvedValue(null); // idempotency pre-check
    mockedDb.till.findUnique.mockResolvedValue({ id: 1, name: 'Main' } as any);
    mockedDb.product.findUnique.mockResolvedValue(makeProduct()); // price/qty checks pass, no recipes
    (splitLineTax as jest.Mock).mockReturnValue({ taxableAmount: 5, taxAmount: 0 });
    (calculateTransactionCost as jest.Mock).mockResolvedValue({
      totalCost: 4,
      hasAllCosts: true,
      items: [{ variantId: 1, unitCost: 4, totalCost: 4 }],
    });
    mockedDb.transaction.create.mockResolvedValue({
      id: 42,
      subtotal: 5, tax: 0, tip: 0, total: 5, discount: 5,
      status: 'completed',
      createdAt: new Date('2026-11-21T10:00:00Z'),
    } as any);

    // price 10.00 x 1, discount 5.00, cost 4.00 -> paid 5.00, true margin 1.00 (20%)
    const res = await request(app).post('/api/transactions/process-payment').send({
      items: [{ id: 'l1', variantId: 1, productId: 1, name: 'Vodka', price: 10, quantity: 1, effectiveTaxRate: 0 }],
      subtotal: 10,
      tax: 0,
      tip: 0,
      paymentMethod: 'cash',
      discount: 5,
      discountReason: 'promo',
      tillId: 1,
      tillName: 'Main',
      idempotencyKey: 'margin-test-01',
      issueReceipt: false,
    });

    expect(res.status).toBe(201);
    expect(mockedDb.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subtotal: 5,      // paid (discounted) subtotal
          totalCost: 4,
          grossMargin: 1,   // 5 - 4, NOT 10 - 4 = 6
          marginPercent: 20 // 1 / 5, NOT 6 / 10 = 60
        }),
      }),
    );
  });

  it('keeps marginPercent null on a complimentary (fully discounted) sale', async () => {
    (mockedDb.$transaction as jest.Mock).mockImplementation(
      async (fn: (tx: unknown) => unknown) => fn(mockedDb),
    );
    mockedDb.settings.findFirst.mockResolvedValue({
      taxMode: 'none',
      allowReceiptFromPaymentModal: true,
    } as any);
    mockedDb.transaction.findFirst.mockResolvedValue(null);
    mockedDb.till.findUnique.mockResolvedValue({ id: 1, name: 'Main' } as any);
    mockedDb.product.findUnique.mockResolvedValue(makeProduct());
    (splitLineTax as jest.Mock).mockReturnValue({ taxableAmount: 0, taxAmount: 0 });
    (calculateTransactionCost as jest.Mock).mockResolvedValue({
      totalCost: 4,
      hasAllCosts: true,
      items: [{ variantId: 1, unitCost: 4, totalCost: 4 }],
    });
    mockedDb.transaction.create.mockResolvedValue({
      id: 43,
      subtotal: 0, tax: 0, tip: 0, total: 0, discount: 10,
      status: 'complimentary',
      createdAt: new Date('2026-11-21T10:05:00Z'),
    } as any);

    const res = await request(app).post('/api/transactions/process-payment').send({
      items: [{ id: 'l1', variantId: 1, productId: 1, name: 'Vodka', price: 10, quantity: 1, effectiveTaxRate: 0 }],
      subtotal: 10,
      tax: 0,
      tip: 0,
      paymentMethod: 'cash',
      discount: 10,
      discountReason: 'comp',
      tillId: 1,
      tillName: 'Main',
      idempotencyKey: 'margin-test-02',
      issueReceipt: false,
    });

    expect(res.status).toBe(201);
    expect(mockedDb.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subtotal: 0,
          totalCost: 4,
          grossMargin: -4,      // legitimate negative: comp'd but cost consumed
          marginPercent: null   // divide-by-zero guard: paidSubtotal === 0
        }),
      }),
    );
  });
});

// Stored total must DERIVE from the paid split (paidSubtotal + paidTax + tip):
// the discount scales each line BEFORE tax (VAT recomputed on the discounted
// base), so subtotal + tax + tip === total exactly — the old
// preDiscountTotal - discount formula disagreed by discount × taxRate in
// exclusive mode, and with the printed receipt breakdown.
describe('POST /api/transactions/process-payment — stored total derives from paid split', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (splitLineTax as jest.Mock).mockImplementation(realSplitLineTax);
  });

  const threeLines = [1, 2, 3].map((n) => ({
    id: `l${n}`, productId: 1, variantId: 1, name: 'Vodka',
    price: 10, quantity: 1, effectiveTaxRate: 0.22,
  }));

  const mockHappyPath = (taxMode: 'inclusive' | 'exclusive') => {
    (mockedDb.$transaction as jest.Mock).mockImplementation(
      async (fn: (tx: unknown) => unknown) => fn(mockedDb),
    );
    mockedDb.settings.findFirst.mockResolvedValue({
      taxMode,
      allowReceiptFromPaymentModal: true,
    } as any);
    mockedDb.transaction.findFirst.mockResolvedValue(null); // idempotency pre-check
    mockedDb.till.findUnique.mockResolvedValue({ id: 1, name: 'Main' } as any);
    mockedDb.product.findUnique.mockResolvedValue(makeProduct()); // price/qty checks pass, no recipes
    (calculateTransactionCost as jest.Mock).mockResolvedValue({
      totalCost: null, hasAllCosts: false, items: [],
    });
    mockedDb.orderSession.findFirst.mockResolvedValue(null);
    mockedDb.transaction.create.mockResolvedValue({
      id: 50,
      subtotal: 0, tax: 0, tip: 0, total: 0, discount: 1,
      status: 'completed',
      createdAt: new Date('2026-11-21T10:10:00Z'),
    } as any);
  };

  const storedData = () =>
    (mockedDb.transaction.create as jest.Mock).mock.calls[0][0].data;

  it('exclusive: 3×10 @22% with €1 discount stores total 35.40 (29.01 + 6.39)', async () => {
    mockHappyPath('exclusive');

    // Client sends UNDISCOUNTED split: 30.00 subtotal, 6.60 tax (accepted with tolerance).
    const res = await request(app).post('/api/transactions/process-payment').send({
      items: threeLines,
      subtotal: 30,
      tax: 6.6,
      tip: 0,
      paymentMethod: 'cash',
      discount: 1,
      discountReason: 'promo',
      tillId: 1,
      tillName: 'Main',
      idempotencyKey: 'paid-split-ex1',
      issueReceipt: false,
    });

    expect(res.status).toBe(201);
    const data = storedData();
    // factor = 1 - 1/30 → allocation [9.66, 9.67, 9.67] Σ 29.00 EXACTLY
    // (30.00 − 1.00; the old per-line rounding stored 29.01, leaking a cent);
    // tax round(9.66×0.22)=2.13 and round(9.67×0.22)=2.13 → 6.39
    expect(data.subtotal).toBe(29);
    expect(data.tax).toBe(6.39);
    expect(data.total).toBe(35.39); // subtotal + tax + tip, NOT 30 + 6.6 - 1 = 35.60
    expect(Number(data.subtotal) + Number(data.tax) + Number(data.tip)).toBeCloseTo(Number(data.total), 2);
    expect(data.status).toBe('completed');
  });

  it('inclusive: same scenario stores total === paidSubtotal + paidTax (29.01)', async () => {
    mockHappyPath('inclusive');

    // Client sends UNDISCOUNTED split: 24.60 subtotal (8.20×3), 5.40 tax.
    const res = await request(app).post('/api/transactions/process-payment').send({
      items: threeLines,
      subtotal: 24.6,
      tax: 5.4,
      tip: 0,
      paymentMethod: 'cash',
      discount: 1,
      discountReason: 'promo',
      tillId: 1,
      tillName: 'Main',
      idempotencyKey: 'paid-split-in1',
      issueReceipt: false,
    });

    expect(res.status).toBe(201);
    const data = storedData();
    // allocation [9.66, 9.67, 9.67] Σ 29.01→29.00 gross; taxable round(9.66/1.22)=7.92,
    // round(9.67/1.22)=7.93 → 7.92+7.93+7.93 = 23.78, tax 1.74×3 = 5.22
    expect(data.subtotal).toBe(23.78);
    expect(data.tax).toBe(5.22);
    expect(data.total).toBe(29);
    expect(Number(data.subtotal) + Number(data.tax) + Number(data.tip)).toBeCloseTo(Number(data.total), 2);
  });

  it('a discount that wipes the lines with a tip keeps total = tip and status completed', async () => {
    mockHappyPath('exclusive');

    const res = await request(app).post('/api/transactions/process-payment').send({
      items: threeLines,
      subtotal: 30,
      tax: 6.6,
      tip: 2,
      paymentMethod: 'cash',
      discount: 30, // >= lines total: factor 0, nothing paid on the lines
      discountReason: 'comp',
      tillId: 1,
      tillName: 'Main',
      idempotencyKey: 'paid-split-tip1',
      issueReceipt: false,
    });

    expect(res.status).toBe(201);
    const data = storedData();
    expect(data.subtotal).toBe(0);
    expect(data.tax).toBe(0);
    expect(data.total).toBe(2); // customer still owes the tip
    expect(data.status).toBe('completed'); // complimentary only when NOTHING is owed
  });
});

// A negative tip used to drive the stored total to ~0.01 (line totals + tip).
// The core must reject it before any write, for BOTH callers (process-payment
// and the table-check pay path).
describe('POST /api/transactions/process-payment — negative tip rejected', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('tip -49 returns 400 with code NEGATIVE_TIP and creates no transaction', async () => {
    // Till lookup in the handler must pass so the request reaches the core
    mockedDb.till.findUnique.mockResolvedValue({ id: 1, name: 'Main' } as any);
    const res = await request(app).post('/api/transactions/process-payment').send({
      items: [
        { id: 'l1', productId: 1, variantId: 1, name: 'Vodka', price: 10, quantity: 1, effectiveTaxRate: 0.22 },
      ],
      subtotal: 10,
      tax: 2.2,
      tip: -49,
      paymentMethod: 'cash',
      discount: 0,
      tillId: 1,
      tillName: 'Main',
      idempotencyKey: 'neg-tip-1',
      issueReceipt: false,
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NEGATIVE_TIP');
    expect(mockedDb.transaction.create).not.toHaveBeenCalled();
  });
});
