process.env.CLOUD_MODE = '1';

import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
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
    mockedPrisma.product.findUnique.mockResolvedValue(null); // no product match -> no stock logic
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

  it('mode B: amount matching items total is accepted', async () => {
    const check = makeCheck();
    mockedPrisma.tableCheck.findUnique
      .mockResolvedValueOnce(check as any)
      .mockResolvedValueOnce({ ...check, items: JSON.stringify([makeItem({ quantity: 1 })]), version: 1 } as any);
    mockedPrisma.settings.findFirst.mockResolvedValue({ taxMode: 'none' } as any);
    mockedPrisma.product.findUnique.mockResolvedValue(null);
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
    mockedPrisma.product.findUnique.mockResolvedValue(null);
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
    mockedPrisma.product.findUnique.mockResolvedValue(null);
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
    mockedPrisma.product.findUnique.mockResolvedValue(null);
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

  it('unknown check id returns 404', async () => {
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(null);

    const res = await pay(validBody());

    expect(res.status).toBe(404);
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
  });

  it('paid check returns 409', async () => {
    mockedPrisma.tableCheck.findUnique.mockResolvedValueOnce(makeCheck({ status: 'paid' }) as any);

    const res = await pay(validBody());

    expect(res.status).toBe(409);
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
