import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { tillsRouter } from '../../handlers/tills';
import { db } from '../../db';

// Deleting a till removes it from every category's visibleTillIds. That column
// is Json: the handler once wrote JSON.stringify(list), i.e. the STRING "[]",
// which the POS reads as "hidden on this till" — one till delete emptied the
// whole product grid. The stored value must be a real array.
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
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../../services/tenantContext', () => ({
  getTenantContext: () => 1,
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
app.use('/api/tills', tillsRouter);

describe('DELETE /api/tills/:id — category visibleTillIds', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.till.findUnique.mockResolvedValue({ id: 3, name: 'QA Till' } as any);
    mockedDb.transaction.count.mockResolvedValue(0);
    mockedDb.tableCheck.count.mockResolvedValue(0);
    mockedDb.tab.count.mockResolvedValue(0);
    mockedDb.variantLayout.count.mockResolvedValue(0);
    mockedDb.till.delete.mockResolvedValue({ id: 3 } as any);
  });

  it('stores real arrays (and heals a legacy string list) instead of JSON strings', async () => {
    mockedDb.category.findMany.mockResolvedValue([
      { id: 1, visibleTillIds: [1, 3] },
      { id: 2, visibleTillIds: '[3]' },
      { id: 3, visibleTillIds: null },
    ] as any);

    const res = await request(app).delete('/api/tills/3');

    expect(res.status).toBe(204);
    expect(mockedDb.category.update).toHaveBeenCalledTimes(2);
    const updates = mockedDb.category.update.mock.calls.map((c) => c[0]);
    expect(updates[0]).toEqual({ where: { id: 1 }, data: { visibleTillIds: { set: [1] } } });
    expect(updates[1]).toEqual({ where: { id: 2 }, data: { visibleTillIds: { set: [] } } });
    // Null (= visible everywhere) is left untouched.
    expect(mockedDb.category.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: 3 } }));
    for (const call of mockedDb.category.update.mock.calls) {
      expect(typeof (call[0] as any).data.visibleTillIds.set).not.toBe('string');
    }
  });
});
