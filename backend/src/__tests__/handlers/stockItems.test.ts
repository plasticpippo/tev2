import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { stockItemsRouter } from '../../handlers/stockItems';
import { prisma } from '../../prisma';

// Guards the atomic stock decrement in PUT /api/stock-items/update-levels:
// a guarded updateMany that matches 0 rows must roll back the whole
// transaction and surface a 409 naming the stock item.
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
  (req as any).t = (key: string, opts?: any) =>
    opts ? `${key}:${JSON.stringify(opts)}` : key;
  next();
});
app.use('/api/stock-items', stockItemsRouter);

const stockItemId = '123e4567-e89b-42d3-a456-426614174000';

describe('PUT /api/stock-items/update-levels — guarded decrement (item 8)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 409 naming the item when the guarded decrement matches 0 rows', async () => {
    // Pre-validation passes with plenty of stock...
    mockedPrisma.stockItem.findMany.mockResolvedValue([
      { id: stockItemId, name: 'Gin Bottle', quantity: 10 } as any,
    ]);
    // ...but by the time the guarded decrement runs the row has less (race).
    const txUpdateMany = jest.fn().mockResolvedValue({ count: 0 });
    const txFindUnique = jest
      .fn<Promise<{ id: string; name: string; quantity: number } | null>, []>()
      .mockResolvedValue({ id: stockItemId, name: 'Gin Bottle', quantity: 2 });
    mockedPrisma.$transaction.mockImplementation(async (fn: any) =>
      fn({
        stockItem: { updateMany: txUpdateMany, findUnique: txFindUnique },
      })
    );

    const res = await request(app).put('/api/stock-items/update-levels').send({
      consumptions: [{ stockItemId, quantity: 5 }],
      reason: 'bar order',
    });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Gin Bottle');
    // The guarded write actually attempted with the gte condition.
    expect(txUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: stockItemId, quantity: { gte: 5 } },
        data: { quantity: { decrement: 5 } },
      })
    );
    // No adjustment record was written.
    expect(res.status).not.toBe(200);
  });

  it('completes when the guarded decrement matches the row', async () => {
    mockedPrisma.stockItem.findMany.mockResolvedValue([
      { id: stockItemId, name: 'Gin Bottle', quantity: 10 } as any,
    ]);
    const txUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const txFindUnique = jest.fn().mockResolvedValue({ name: 'Gin Bottle' });
    const txAdjustmentCreate = jest.fn().mockResolvedValue({});
    mockedPrisma.$transaction.mockImplementation(async (fn: any) =>
      fn({
        stockItem: { updateMany: txUpdateMany, findUnique: txFindUnique },
        stockAdjustment: { create: txAdjustmentCreate },
      })
    );

    const res = await request(app).put('/api/stock-items/update-levels').send({
      consumptions: [{ stockItemId, quantity: 5 }],
      reason: 'bar order',
    });

    expect(res.status).toBe(200);
    expect(txAdjustmentCreate).toHaveBeenCalledTimes(1);
  });
});
