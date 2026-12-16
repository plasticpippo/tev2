import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { tabsRouter } from '../../handlers/tabs';
import { db } from '../../db';

// Tab.items is a Prisma Json column: handlers must store the plain array (never
// JSON.stringify — double encoding) and PUT /:id must normalize items like the
// GET paths do (safeJsonParse), so the client's saved.items.map always works.

jest.mock('../../db', () => ({
  db: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'caller', role: 'CASHIER' };
    next();
  },
}));

jest.mock('../../utils/logger', () => ({
  logInfo: jest.fn(),
  logWarn: jest.fn(),
  logError: jest.fn(),
}));

const mockedDb = db as unknown as DeepMockProxy<PrismaClient>;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/tabs', tabsRouter);

const validItem = { id: 'i1', variantId: 11, productId: 3, name: 'Espresso', price: 1.5, quantity: 2 };

describe('Tab.items — plain arrays in, arrays out', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.$transaction.mockImplementation(((fn: (tx: PrismaClient) => unknown) =>
      fn(mockedDb as unknown as PrismaClient)) as never);
  });

  it('POST /api/tabs stores items as a plain array, not a JSON string', async () => {
    mockedDb.tab.findFirst.mockResolvedValue(null);
    mockedDb.tab.create.mockResolvedValue({ id: 9, name: 'Test', items: [validItem], createdAt: new Date('2026-12-16T10:00:00.000Z') } as any);

    const res = await request(app)
      .post('/api/tabs')
      .send({ name: 'Test', items: [validItem], tillId: 1, tillName: 'Bar' });

    expect(res.status).toBe(201);
    const data = mockedDb.tab.create.mock.calls[0][0].data;
    expect(Array.isArray(data.items)).toBe(true);
    expect(data.items).toEqual([validItem]);
  });

  it('PUT /api/tabs/:id stores the plain array and returns items normalized to an array', async () => {
    mockedDb.tab.updateMany.mockResolvedValue({ count: 1 } as any);
    // Legacy row: items double-encoded as a JSON string.
    mockedDb.tab.findUnique.mockResolvedValue({
      id: 5,
      name: 'T',
      items: JSON.stringify([validItem]),
      version: 2,
      createdAt: new Date('2026-12-16T10:00:00.000Z'),
    } as any);

    const res = await request(app)
      .put('/api/tabs/5')
      .send({ version: 1, items: [validItem] });

    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([validItem]);
    expect(res.body.createdAt).toBe('2026-12-16T10:00:00.000Z');
    const data = mockedDb.tab.updateMany.mock.calls[0][0].data;
    expect(Array.isArray(data.items)).toBe(true);
    expect(data.items).toEqual([validItem]);
  });

  it('POST /api/tabs/:id/items stores the merged array, not a JSON string', async () => {
    mockedDb.tab.findUnique.mockResolvedValue({ id: 5, items: [], version: 1, createdAt: new Date('2026-12-16T10:00:00.000Z') } as any);
    mockedDb.tab.update.mockResolvedValue({ id: 5, items: [validItem], version: 2, createdAt: new Date('2026-12-16T10:00:00.000Z') } as any);

    const res = await request(app)
      .post('/api/tabs/5/items')
      .send({ items: [validItem] });

    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([validItem]);
    const data = mockedDb.tab.update.mock.calls[0][0].data;
    expect(Array.isArray(data.items)).toBe(true);
    expect(data.items).toEqual([validItem]);
  });
});
