import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { tillsRouter } from '../../handlers/tills';
import { db } from '../../db';

// Guards the duplicate-name rule on POST/PUT /api/tills: tills are selected by
// name in the POS UI, so a duplicate name must 400 and never create a row.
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
  getTenantContext: () => 7,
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

// Tenant-scoped rows the duplicate guard compares against (db.till.findMany
// only ever sees the caller's tenant rows via the tenant extension).
const tenantTills = [
  { id: 1, name: 'Bar' },
  { id: 2, name: 'Sala ' },
];

describe('tills duplicate name guard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.till.findMany.mockResolvedValue(tenantTills as any);
  });

  it('POST rejects an exact duplicate name with 400 and creates nothing', async () => {
    const res = await request(app).post('/api/tills').send({ name: 'Bar' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:tills.duplicateName');
    expect(mockedDb.till.create).not.toHaveBeenCalled();
  });

  it('POST rejects a case/whitespace-insensitive duplicate', async () => {
    const res = await request(app).post('/api/tills').send({ name: '  bAR ' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:tills.duplicateName');
    expect(mockedDb.till.create).not.toHaveBeenCalled();
  });

  it('POST allows a name not used by this tenant (tenancy isolation)', async () => {
    mockedDb.till.findMany.mockResolvedValue([] as any); // other tenant's rows are not visible
    mockedDb.till.create.mockResolvedValue({ id: 3, name: 'Bar' } as any);

    const res = await request(app).post('/api/tills').send({ name: 'Bar' });

    expect(res.status).toBe(201);
    expect(mockedDb.till.create).toHaveBeenCalledWith({
      data: { tenantId: 7, name: 'Bar' },
    });
  });

  it('PUT rejects renaming to another till\'s name with 400', async () => {
    const res = await request(app).put('/api/tills/1').send({ name: 'Sala' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:tills.duplicateName');
    expect(mockedDb.till.update).not.toHaveBeenCalled();
  });

  it('PUT allows renaming a till to its own current name (200)', async () => {
    mockedDb.till.update.mockResolvedValue({ id: 1, name: 'Bar' } as any);

    const res = await request(app).put('/api/tills/1').send({ name: 'Bar' });

    expect(res.status).toBe(200);
    expect(mockedDb.till.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { name: 'Bar' },
    });
  });
});
