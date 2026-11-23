process.env.CLOUD_MODE = '1';

import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient, Prisma } from '@prisma/client';
import tableChecksRouter from '../../handlers/tableChecks';
import { runWithTenantContext } from '../../services/tenantContext';
import { prisma } from '../../prisma';

// Split-pay endpoint tests on a bare express app: db is a deep Prisma mock,
// auth/role middlewares are stubbed to an ADMIN user, req.t echoes keys.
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

jest.mock('../../services/costCalculationService', () => ({
  calculateTransactionCost: jest.fn(),
}));

import { calculateTransactionCost } from '../../services/costCalculationService';

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

const app = express();
app.use(express.json());
// F-07: cloud mode requires an ALS tenant context (getTenantContext throws
// without one). tenantMiddleware provides it in production — mirror that here.
app.use((req: Request, _res: Response, next: NextFunction) => {
  runWithTenantContext(1, next);
});
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test-correlation';
  next();
});
app.use('/api/table-checks', tableChecksRouter);

const CHECK_ID = 'check-1';
const TABLE_ID = 'table-1';

const makeItem = (overrides: Partial<{ id: string; variantId: number; productId: number; name: string; price: number; quantity: number }> = {}) => ({
  id: 'item-1',
  variantId: 10,
  productId: 100,
  name: 'Beer',
  price: 5,
  quantity: 2,
  effectiveTaxRate: 0,
  taxRateName: 'None',
  taxRatePercent: 0,
  ...overrides,
});

const makeProduct = (price = 5) => ({
  // Resolvable product for the core's fail-closed price/quantity checks;
  // variant price must match the item's client price. Empty stockConsumption
  // keeps the stock-decrement path off.
  id: 100,
  name: 'Beer',
  categoryId: 1,
  tenantId: 1,
  category: { id: 1, name: 'Drinks' },
  variants: [{ id: 10, name: 'Pint', price, stockConsumption: [] }],
});

const makeCheck = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: CHECK_ID,
  name: 'Check 1',
  items: JSON.stringify([makeItem()]),
  payments: null,
  status: 'open',
  tableId: TABLE_ID,
  tillId: 1,
  tillName: 'Main',
  version: 0,
  tenantId: 1,
  createdAt: new Date('2026-09-21T10:00:00Z'),
  updatedAt: new Date('2026-09-21T10:00:00Z'),
  ...overrides,
});

// The pay handler composes db.$transaction(...) from the tenant-scoped
// wrapper; mock it to invoke the callback with a tx that routes back to the
// same deep mock (all tx.* calls resolve against mockedPrisma models).
beforeAll(() => {
  (mockedPrisma as any).$transaction.mockImplementation(async (fn: any) => fn(mockedPrisma));
});

beforeEach(() => {
  jest.clearAllMocks();
  (mockedPrisma as any).$transaction.mockImplementation(async (fn: any) => fn(mockedPrisma));
});

const pay = (body: Record<string, unknown>, id = CHECK_ID) =>
  request(app).post(`/api/table-checks/${id}/pay`).send(body);

const validBody = (overrides: Record<string, unknown> = {}) => ({
  items: [makeItem({ quantity: 1 })],
  method: 'cash',
  idempotencyKey: 'idem-key-12345',
  issueReceipt: false,
  ...overrides,
});

// The core's transaction.create result (subset of fields the handler reads).
const createdTx = {
  id: 42,
  subtotal: 5,
  tax: 0,
  tip: 0,
  total: 5,
  discount: 0,
  status: 'completed',
  createdAt: new Date('2026-09-21T10:05:00Z'),
};

describe('POST /api/table-checks/:id/pay', () => {
  it('mode A happy path: pays items, decrements, appends payment, stays open when items remain', async () => {
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)   // load inside $transaction
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([makeItem({ quantity: 1 })]), version: 1 } as any); // re-read after update
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct()); // price/qty checks pass, no recipes
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'open' }] as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    const res = await pay(validBody());

    expect(res.status).toBe(200);
    expect(res.body.transaction.id).toBe(42);
    expect(mockedPrisma.transaction.create).toHaveBeenCalledTimes(1);
    // items decremented: quantity 2 -> 1 remaining
    const updateArg = mockedPrisma.tableCheck.update.mock.calls[0][0];
    expect(JSON.parse(updateArg.data.items as string)).toEqual([makeItem({ quantity: 1 })]);
    expect(updateArg.data.status).toBe('open'); // partial: stays open
    expect(updateArg.data.version).toEqual({ increment: 1 });
    const payments = updateArg.data.payments as unknown as any[];
    expect(payments).toHaveLength(1);
    expect(payments[0].amount).toBe(5);
    expect(payments[0].method).toBe('cash');
    expect(payments[0].transactionId).toBe(42);
    expect(res.body.order.status).toBe('open');
  });

  it('atomicity: fiscal core joins the caller $transaction (externalTx), no nested commit', async () => {
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([makeItem({ quantity: 1 })]), version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct()); // price/qty checks pass, no recipes
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'open' }] as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    const res = await pay(validBody());

    expect(res.status).toBe(200);
    expect(mockedPrisma.transaction.create).toHaveBeenCalledTimes(1);
    // Exactly ONE interactive transaction per pay request: the core must run
    // on the handler's tx (externalTx) so the fiscal transaction + stock
    // decrement commit atomically with the tableCheck update. A nested
    // db.$transaction from the core would show up here as a second call and
    // commit before the check update, leaving stock deducted if the outer
    // transaction rolled back.
    expect((mockedPrisma as any).$transaction).toHaveBeenCalledTimes(1);
    // Document issuance was deferred by the core and runs post-commit; with
    // issueReceipt: false nothing is issued and no document fields leak.
    expect(res.body.receipt).toBeUndefined();
    expect(res.body.documentError).toBeUndefined();
  });

  it('mode B: amount/items cent-exact mismatch returns 422 and creates nothing', async () => {
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(check as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);

    const res = await pay(validBody({ amount: 4.99 })); // items total 5.00

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('AMOUNT_MISMATCH');
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
    expect(mockedPrisma.tableCheck.update).not.toHaveBeenCalled();
  });

  it('fail closed: unresolvable productId returns 400 PRICE_MISMATCH and creates nothing', async () => {
    // The scoped client returns null for a non-existent or cross-tenant
    // product; the sale must be rejected instead of stored at client price.
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(check as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(null); // does not resolve (scoped client: null for unknown/cross-tenant ids)
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);

    const res = await pay(validBody());

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PRICE_MISMATCH');
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
    expect(mockedPrisma.tableCheck.update).not.toHaveBeenCalled();
  });

  it('items missing effectiveTaxRate pay with 0 VAT (client-normalized contract), not 22%', async () => {
    // OrderContext normalizes absent rates to Number(...) || 0 and the pay
    // handler declares tax: 0 — an item without effectiveTaxRate must
    // compute tax 0, not the document-services 22% default (which 422s).
    const bodyItem = makeItem({ quantity: 1 });
    delete (bodyItem as Record<string, unknown>).effectiveTaxRate;
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([makeItem({ quantity: 1 })]), version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'exclusive' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct());
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'completed' }] as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    const res = await pay(validBody({ items: [bodyItem] }));

    expect(res.status).toBe(200);
    const createArg = mockedPrisma.transaction.create.mock.calls[0][0];
    expect(createArg.data.tax).toBe(0);
    expect(createArg.data.subtotal).toBe(5);
  });

  it('exclusive mode with taxed items pays the gross sum: no 422, stored VAT correct', async () => {
    // Split-pay C1: the declared amount is the gross line sum (what the
    // customer pays), not a client tax computation — skipTotalsValidation
    // must bypass the ±0.01 subtotal/tax comparisons while the core still
    // computes and stores the canonical VAT for the lines.
    const bodyItem = makeItem({ price: 100, quantity: 2, effectiveTaxRate: 0.22, taxRateName: 'Standard', taxRatePercent: 22 } as any);
    const check = makeCheck({ items: JSON.stringify([bodyItem]) });
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([]), status: 'paid', version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'exclusive' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct(100)); // item priced 100
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'completed' }] as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    const res = await pay(validBody({ items: [bodyItem], amount: 200 }));

    expect(res.status).toBe(200); // was 422 AMOUNT_MISMATCH before the fix
    const createArg = mockedPrisma.transaction.create.mock.calls[0][0];
    // Core's canonical exclusive-mode split: taxable 200, VAT 44, total 244
    // (stored total exceeds the 200 handed over — gross-priced lines).
    expect(createArg.data.subtotal).toBe(200);
    expect(createArg.data.tax).toBe(44);
    expect(createArg.data.total).toBe(244);
    // The customer is charged the gross sum, not 244.
    const updateArg = mockedPrisma.tableCheck.update.mock.calls[0][0];
    expect((updateArg.data.payments as unknown as any[])[0].amount).toBe(200);
  });

  it('mode B: amount matching items total is accepted', async () => {
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([makeItem({ quantity: 1 })]), version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct());
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'open' }] as any);

    const res = await pay(validBody({ amount: 5 }));

    expect(res.status).toBe(200);
    expect(mockedPrisma.transaction.create).toHaveBeenCalledTimes(1);
  });

  it('insufficient quantity returns 409 ITEM_QUANTITY and creates nothing', async () => {
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(check as any);

    const res = await pay(validBody({ items: [makeItem({ quantity: 3 })] })); // only 2 on the check

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ITEM_QUANTITY');
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
  });

  it('fully paid flips status to paid and recomputes the table', async () => {
    const check = makeCheck({ items: JSON.stringify([makeItem({ quantity: 1 })]) });
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([]), status: 'paid', version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct());
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([] as any); // no occupying checks -> free
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    const res = await pay(validBody({ items: [makeItem({ quantity: 1 })] }));

    expect(res.status).toBe(200);
    const updateArg = mockedPrisma.tableCheck.update.mock.calls[0][0];
    expect(updateArg.data.status).toBe('paid');
    expect(JSON.parse(updateArg.data.items as string)).toEqual([]);
    // recompute ran against the table inside the same transaction
    expect(mockedPrisma.tableCheck.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tableId: TABLE_ID } })
    );
    expect(res.body.order.status).toBe('paid');
  });

  it('partial payment leaves status open (bill_requested preserved)', async () => {
    const check = makeCheck({ status: 'bill_requested' });
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([makeItem({ quantity: 1 })]), version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct());
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'bill_requested' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'bill_requested' }] as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    const res = await pay(validBody());

    expect(res.status).toBe(200);
    const updateArg = mockedPrisma.tableCheck.update.mock.calls[0][0];
    expect(updateArg.data.status).toBe('bill_requested'); // partial: unchanged
  });

  it('idempotency: same key twice returns the same transaction and decrements once', async () => {
    const check = makeCheck();
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'open' }] as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    // First call: no existing transaction found.
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([makeItem({ quantity: 1 })]), version: 1 } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct());
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.findFirst.mockResolvedValueOnce(null);

    const first = await pay(validBody());
    expect(first.status).toBe(200);
    expect(mockedPrisma.transaction.create).toHaveBeenCalledTimes(1);
    expect(mockedPrisma.tableCheck.update).toHaveBeenCalledTimes(1);

    // Second call with the same key: pre-check finds the existing transaction.
    jest.clearAllMocks();
    (mockedPrisma as any).$transaction.mockImplementation(async (fn: any) => fn(mockedPrisma));
    mockedPrisma.transaction.findFirst.mockResolvedValueOnce(createdTx as any); // idempotency pre-check
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(check as any); // check load
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce({ ...check, version: 1 } as any); // re-read

    const second = await pay(validBody());
    expect(second.status).toBe(200);
    expect(second.body.transaction.id).toBe(42);
    expect(second.body._meta).toEqual({ idempotent: true });
    // No side effects re-applied on replay:
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
    expect(mockedPrisma.tableCheck.update).not.toHaveBeenCalled();
  });

  it('duplicate-variant lines get per-line costs, not the last line repeated', async () => {
    // Two lines of variant 7 (qty 1 and qty 3): calculateTransactionCost returns
    // one entry per line; each TransactionItem row must take its OWN line's
    // totalCost (2 and 6), not the last line's 6 for both (cogs 12 vs 8).
    const lineA = makeItem({ id: 'item-a', variantId: 7, productId: 70, quantity: 1 });
    const lineB = makeItem({ id: 'item-b', variantId: 7, productId: 70, quantity: 3 });
    const check = makeCheck({ items: JSON.stringify([lineA, lineB]) });
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([]), status: 'paid', version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct());
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    mockedPrisma.transaction.create.mockResolvedValue(createdTx as any);
    mockedPrisma.tableCheck.update.mockResolvedValue({} as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([] as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);
    (calculateTransactionCost as jest.Mock).mockResolvedValueOnce({
      items: [
        { variantId: 7, unitCost: 2, totalCost: 2 },   // line A: qty 1 x 2.00
        { variantId: 7, unitCost: 2, totalCost: 6 },   // line B: qty 3 x 2.00
      ],
      totalCost: 8,
      hasAllCosts: true,
    });

    const res = await pay(validBody({ items: [lineA, lineB], amount: 20 })); // 5*1 + 5*3

    expect(res.status).toBe(200);
    // transaction.totalCost is still the sum over ALL lines
    expect(mockedPrisma.transaction.create.mock.calls[0][0].data.totalCost).toBe(8);
    // Per-row costs land 1:1 on per-line rows
    const rows = (mockedPrisma.transactionItem.createMany.mock.calls[0]?.[0] as { data: Array<{ totalCost: number | null }> } | undefined)?.data ?? [];
    expect(rows.map(r => r.totalCost)).toEqual([2, 6]);
  });

  it('unknown check id returns 404', async () => {
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(null);

    const res = await pay(validBody());

    expect(res.status).toBe(404);
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
  });

  it('paid check returns 409 when the key matches no prior transaction', async () => {
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(makeCheck({ status: 'paid' }) as any);
    mockedPrisma.transaction.findFirst.mockResolvedValueOnce(null); // idempotency probe: no match

    const res = await pay(validBody());

    expect(res.status).toBe(409);
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
  });

  it('retry after full payment with the same idempotencyKey replays 200 instead of 409', async () => {
    const paidCheck = makeCheck({ status: 'paid', items: JSON.stringify([]) });
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(paidCheck as any) // check load inside $transaction
      .mockResolvedValueOnce(paidCheck as any); // re-read for the response
    mockedPrisma.transaction.findFirst.mockResolvedValueOnce(createdTx as any); // idempotency probe: match
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'free' } as any);

    const res = await pay(validBody({ items: [makeItem({ quantity: 1 })] }));

    expect(res.status).toBe(200);
    expect(res.body.transaction.id).toBe(42);
    expect(res.body._meta).toEqual({ idempotent: true });
    expect(res.body.order.status).toBe('paid');
    // No side effects re-applied on replay:
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
    expect(mockedPrisma.tableCheck.update).not.toHaveBeenCalled();
  });

  it('expired-key partial-payment retry after the 24h window returns 200 replay, not 500', async () => {
    // Check still OPEN: the PAID probe doesn't fire, the pre-check misses the
    // expired key, the insert P2002s on the unique constraint, and the core
    // rethrows IdempotentRaceError — the handler replays the winner outside
    // the aborted transaction instead of 500-ing forever.
    const check = makeCheck();
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(makeProduct());
    mockedPrisma.orderSession.findFirst.mockResolvedValue(null);
    (calculateTransactionCost as jest.Mock).mockResolvedValue({
      items: [], totalCost: 0, hasAllCosts: true,
    });
    mockedPrisma.transaction.findFirst
      .mockResolvedValueOnce(null) // core pre-check: key expired -> miss
      .mockResolvedValue(createdTx as any); // P2002 race confirm + handler replay
    mockedPrisma.transaction.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      })
    );
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any) // check load inside $transaction
      .mockResolvedValueOnce({ ...check, version: 1 } as any); // re-read for response
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);

    const res = await pay(validBody());

    expect(res.status).toBe(200);
    expect(res.body.transaction.id).toBe(42);
    expect(res.body._meta).toEqual({ idempotent: true });
    expect(res.body.order.status).toBe('open');
    // No side effects re-applied on replay:
    expect(mockedPrisma.tableCheck.update).not.toHaveBeenCalled();
    expect(mockedPrisma.transactionItem.createMany).not.toHaveBeenCalled();
  });

  it('missing/invalid idempotencyKey returns 400', async () => {
    const res = await pay(validBody({ idempotencyKey: 'short' }));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/table-checks get-or-create', () => {
  const createApp = () => app; // same router

  it('returns the existing open check with 200 instead of creating a second one', async () => {
    const existing = makeCheck();
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'occupied' } as any);
    mockedPrisma.tableCheck.findFirst.mockResolvedValue(existing as any);

    const res = await request(createApp()).post('/api/table-checks').send({ tableId: TABLE_ID });

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(CHECK_ID);
    expect(mockedPrisma.tableCheck.create).not.toHaveBeenCalled();
  });

  it('creates a new check with 201 when no open check exists', async () => {
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'available' } as any);
    mockedPrisma.tableCheck.findFirst.mockResolvedValue(null);
    mockedPrisma.tableCheck.count.mockResolvedValue(0);
    mockedPrisma.tableCheck.create.mockResolvedValue(makeCheck() as any);
    mockedPrisma.table.findUnique.mockResolvedValue({ id: TABLE_ID, status: 'available' } as any);
    mockedPrisma.tableCheck.findMany.mockResolvedValue([{ status: 'open' }] as any);
    mockedPrisma.table.update.mockResolvedValue({} as any);

    const res = await request(createApp()).post('/api/table-checks').send({ tableId: TABLE_ID });

    expect(res.status).toBe(201);
    expect(mockedPrisma.tableCheck.create).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/table-checks/:id/items append semantics', () => {
  it('appending to a bill_requested check resets it to open', async () => {
    const check = makeCheck({ status: 'bill_requested' });
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, status: 'open', version: 1 } as any);
    mockedPrisma.tableCheck.updateMany.mockResolvedValue({ count: 1 } as any);

    const res = await request(app).post(`/api/table-checks/${CHECK_ID}/items`).send({
      items: [makeItem({ id: 'item-9', variantId: 11, productId: 101, name: 'Water', price: 2, quantity: 1 })],
    });

    expect(res.status).toBe(200);
    const updateArg = mockedPrisma.tableCheck.updateMany.mock.calls[0][0];
    expect(updateArg.data.status).toBe('open');
    expect(updateArg.data.version).toEqual({ increment: 1 });
  });

  it('appending to an open check leaves status untouched', async () => {
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, version: 1 } as any);
    mockedPrisma.tableCheck.updateMany.mockResolvedValue({ count: 1 } as any);

    const res = await request(app).post(`/api/table-checks/${CHECK_ID}/items`).send({
      items: [makeItem({ id: 'item-9', variantId: 11, productId: 101, name: 'Water', price: 2, quantity: 1 })],
    });

    expect(res.status).toBe(200);
    const updateArg = mockedPrisma.tableCheck.updateMany.mock.calls[0][0];
    expect(updateArg.data.status).toBeUndefined();
  });
});
