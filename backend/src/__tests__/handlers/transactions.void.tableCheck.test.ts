// Voiding a transaction that paid part of a table check must undo the pay
// route's effect (tableChecks.ts /:id/pay): the paid items go back into
// check.items, the payment row is dropped, and the check status is
// recomputed — all-payments-voided -> 'open'; a fully-paid-by-others check
// stays 'paid'. Stock restoration is unaffected. Mock pattern mirrors
// transactions.void.test.ts.
import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { transactionsRouter } from '../../handlers/transactions';
import { db } from '../../db';
import { recomputeTableStatus } from '../../utils/tableStatus';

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

jest.mock('../../utils/tableStatus', () => ({
  CHECK_STATUS: { OPEN: 'open', BILL_REQUESTED: 'bill_requested', PAID: 'paid' },
  recomputeTableStatus: jest.fn().mockResolvedValue(undefined),
}));

const mockedDb = db as unknown as DeepMockProxy<PrismaClient>;
const mockedRecompute = recomputeTableStatus as jest.Mock;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/transactions', transactionsRouter);

// Transaction #7: a €2 cash payment covering one line (id 'a') of a table check.
const paidTransaction = {
  id: 7,
  tenantId: 1,
  status: 'completed',
  items: JSON.stringify([{ id: 'a', productId: 1, variantId: 1, name: 'Coffee', quantity: 1, price: 2 }]),
  subtotal: 2, tax: 0, tip: 0, total: 2, discount: 0,
  totalCost: 1, grossMargin: 1, marginPercent: 50, costCalculatedAt: new Date(),
  voidedAt: null, voidReason: null, voidedBy: null,
  createdAt: new Date(),
};

const paymentFor = (transactionId: number, items: Array<Record<string, unknown>>) => ({
  id: `pay-${transactionId}`,
  amount: 2,
  method: 'cash',
  items,
  createdAt: new Date().toISOString(),
  transactionId,
});

const lineA = { id: 'a', productId: 1, variantId: 1, name: 'Coffee', quantity: 1, price: 2 };
const lineB = { id: 'b', productId: 2, variantId: 2, name: 'Tea', quantity: 2, price: 3 };

// Standard void mocks + the linked table check.
const routeVoidWithCheck = (check: Record<string, unknown> | null) => {
  mockedDb.$transaction.mockImplementation((async (fn: (tx: PrismaClient) => unknown) =>
    fn(mockedDb as unknown as PrismaClient)) as never);
  mockedDb.transaction.findUnique.mockResolvedValue(paidTransaction as any);
  mockedDb.transaction.updateMany.mockResolvedValue({ count: 1 } as any);
  mockedDb.stockConsumptionLedger.findMany.mockResolvedValue([
    { stockItemId: 'si-1', stockItemName: 'Coffee', quantity: 1, transactionId: 7 },
  ] as any);
  mockedDb.stockItem.findUnique.mockResolvedValue({ id: 'si-1', name: 'Coffee' } as any);
  mockedDb.transaction.findUniqueOrThrow.mockResolvedValue({
    ...paidTransaction,
    status: 'voided',
  } as any);
  mockedDb.receipt.findFirst.mockResolvedValue(null);
  mockedDb.invoice.findFirst.mockResolvedValue(null);
  // findFirst probes for the check; the handler then takes the row lock and
  // re-reads the check under it — both resolve to the same fixture.
  mockedDb.tableCheck.findFirst.mockResolvedValue(check as any);
  mockedDb.tableCheck.findUnique.mockResolvedValue(check as any);
  mockedDb.tableCheck.update.mockResolvedValue({} as any);
};

const voidTx = () => request(app).post('/api/transactions/7/void').send({ reason: 'mistake' });

describe('POST /api/transactions/:id/void — table check payment undo', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedRecompute.mockClear();
  });

  it('re-adds the paid items to check.items and returns the check to open when all payments are voided (RED)', async () => {
    routeVoidWithCheck({
      id: 'chk-1',
      tableId: 't-1',
      items: JSON.stringify([lineB]),
      payments: [paymentFor(7, [lineA])],
      status: 'open',
      version: 3,
    });

    const res = await voidTx();

    expect(res.status).toBe(200);
    expect(mockedDb.tableCheck.update).toHaveBeenCalledWith({
      where: { id: 'chk-1' },
      data: {
        items: [lineB, lineA],
        payments: [],
        status: 'open',
        version: { increment: 1 },
      },
    });
    expect(mockedRecompute).toHaveBeenCalled();
    expect(mockedRecompute.mock.calls[0][1]).toBe('t-1');
  });

  it('keeps other payments paid and reopens only the voided lines when partially paid', async () => {
    const otherPayment = { ...paymentFor(8, [{ ...lineB, quantity: 1 }]), id: 'pay-8' };
    routeVoidWithCheck({
      id: 'chk-1',
      tableId: 't-1',
      items: JSON.stringify([{ ...lineB, quantity: 1 }]),
      payments: [paymentFor(7, [lineA]), otherPayment],
      status: 'open',
      version: 5,
    });

    const res = await voidTx();

    expect(res.status).toBe(200);
    expect(mockedDb.tableCheck.update).toHaveBeenCalledWith({
      where: { id: 'chk-1' },
      data: {
        items: [{ ...lineB, quantity: 1 }, lineA],
        payments: [otherPayment],
        status: 'open',
        version: { increment: 1 },
      },
    });
  });

  it('stays paid when the remaining payments still cover everything (amount-only voided payment)', async () => {
    const otherPayment = { ...paymentFor(8, [lineA]), id: 'pay-8' };
    routeVoidWithCheck({
      id: 'chk-1',
      tableId: 't-1',
      items: JSON.stringify([]),
      payments: [paymentFor(7, []), otherPayment],
      status: 'paid',
      version: 2,
    });

    const res = await voidTx();

    expect(res.status).toBe(200);
    expect(mockedDb.tableCheck.update).toHaveBeenCalledWith({
      where: { id: 'chk-1' },
      data: {
        items: [],
        payments: [otherPayment],
        status: 'paid',
        version: { increment: 1 },
      },
    });
  });

  it('still restores stock when a table check is involved', async () => {
    routeVoidWithCheck({
      id: 'chk-1',
      tableId: 't-1',
      items: JSON.stringify([lineB]),
      payments: [paymentFor(7, [lineA])],
      status: 'open',
      version: 3,
    });

    const res = await voidTx();

    expect(res.status).toBe(200);
    expect(mockedDb.stockItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'si-1' },
        data: { quantity: { increment: 1 } },
      }),
    );
  });

  it('leaves checks untouched when the transaction is not a table-check payment', async () => {
    routeVoidWithCheck(null);

    const res = await voidTx();

    expect(res.status).toBe(200);
    expect(mockedDb.tableCheck.update).not.toHaveBeenCalled();
    expect(mockedRecompute).not.toHaveBeenCalled();
    expect(mockedDb.stockItem.update).toHaveBeenCalled();
  });
});
