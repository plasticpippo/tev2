import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { tabsRouter } from '../../handlers/tabs';
import { db } from '../../db';

// Role of the (mocked) authenticated caller per test
let currentCallerRole = 'CASHIER';

jest.mock('../../db', () => ({
  db: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'caller', role: currentCallerRole };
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

// NOTE: the real requireRole from middleware/authorization is used — this suite
// exists to pin the DELETE gate to staff roles (CASHIER allowed, others not).

describe('DELETE /api/tabs/:id — role gate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.$transaction.mockImplementation(((fn: (tx: PrismaClient) => unknown) =>
      fn(mockedDb as unknown as PrismaClient)) as never);
    mockedDb.tab.findUnique.mockResolvedValue({ id: 5 } as any);
    mockedDb.tab.delete.mockResolvedValue({ id: 5 } as any);
  });

  it('allows CASHIER to delete a tab', async () => {
    currentCallerRole = 'CASHIER';
    const res = await request(app).delete('/api/tabs/5');
    expect(res.status).toBe(204);
    expect(mockedDb.tab.delete).toHaveBeenCalledWith({ where: { id: 5 } });
  });

  it('allows ADMIN to delete a tab', async () => {
    currentCallerRole = 'ADMIN';
    const res = await request(app).delete('/api/tabs/5');
    expect(res.status).toBe(204);
  });

  it('blocks unknown roles with 403', async () => {
    currentCallerRole = 'GUEST';
    const res = await request(app).delete('/api/tabs/5');
    expect(res.status).toBe(403);
    expect(mockedDb.tab.delete).not.toHaveBeenCalled();
  });
});
