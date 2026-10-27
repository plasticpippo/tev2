import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { tabsRouter } from '../../handlers/tabs';
import { db } from '../../db';

// Pentest F-08: a PUT that doesn't match the optimistic-lock version must
// distinguish "tab doesn't exist in this tenant" (404) from "genuine version
// conflict" (409) — a blanket 409 confirms the id exists cross-tenant.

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

describe('PUT /api/tabs/:id — count 0 disambiguation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.$transaction.mockImplementation(((fn: (tx: PrismaClient) => unknown) =>
      fn(mockedDb as unknown as PrismaClient)) as never);
  });

  it('nonexistent id (findFirst null) → 404', async () => {
    mockedDb.tab.updateMany.mockResolvedValue({ count: 0 } as any);
    mockedDb.tab.findFirst.mockResolvedValue(null);

    const res = await request(app).put('/api/tabs/99999').send({ version: 0 });
    expect(res.status).toBe(404);
    expect(mockedDb.tab.findFirst).toHaveBeenCalledWith({ where: { id: 99999 } });
  });

  it('existing tab with stale version (findFirst hit) → 409', async () => {
    mockedDb.tab.updateMany.mockResolvedValue({ count: 0 } as any);
    mockedDb.tab.findFirst.mockResolvedValue({ id: 5, version: 3 } as any);

    const res = await request(app).put('/api/tabs/5').send({ version: 0 });
    expect(res.status).toBe(409);
  });
});
