import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { Prisma, PrismaClient } from '@prisma/client';
import tablesRouter from '../../handlers/tables';
import { prisma } from '../../prisma';

// Guards the P2002 → 409 mapping in POST/PUT /api/tables: a concurrent
// create/update that wins the (name, roomId) unique race must surface a
// 409 with the duplicateName message, not a generic 500.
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
  (req as any).t = (key: string) => key;
  next();
});
app.use('/api/tables', tablesRouter);

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });

describe('tables P2002 → 409', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('POST returns 409 duplicateName when create hits the unique constraint', async () => {
    mockedPrisma.room.findUnique.mockResolvedValue({ id: '123e4567-e89b-42d3-a456-426614174000' } as any);
    mockedPrisma.table.create.mockRejectedValue(p2002());

    const res = await request(app).post('/api/tables').send({
      name: 'T1',
      roomId: '123e4567-e89b-42d3-a456-426614174000',
    });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('errors:tables.duplicateName');
  });

  it('PUT returns 409 duplicateName when update hits the unique constraint', async () => {
    mockedPrisma.table.findUnique.mockResolvedValue({ id: '123e4567-e89b-42d3-a456-426614174000', status: 'available', version: 0 } as any);
    // Optimistic-lock write is the statement that hits the unique constraint.
    mockedPrisma.table.updateMany.mockRejectedValue(p2002());

    const res = await request(app).put('/api/tables/123e4567-e89b-42d3-a456-426614174000').send({
      name: 'T2',
      version: 0,
    });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('errors:tables.duplicateName');
  });
});
