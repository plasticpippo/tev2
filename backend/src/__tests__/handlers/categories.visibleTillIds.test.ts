import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import categoriesRouter from '../../handlers/categories';
import { db } from '../../db';

// Guards the visibleTillIds contract on /api/categories: legacy rows may hold a
// JSON-encoded string in the jsonb column, and the POS filters categories by
// that array — a raw string would hide every category. Also guards the
// duplicate-name rule on POST/PUT (409) added with it.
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
app.use('/api/categories', categoriesRouter);

describe('categories visibleTillIds mapping', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('GET list unwraps a JSON-encoded string column into a real array', async () => {
    mockedDb.category.findMany.mockResolvedValue([
      { id: 1, name: 'Wine', visibleTillIds: '[1,2]', sortOrder: 0 },
    ] as any);

    const res = await request(app).get('/api/categories');

    expect(res.status).toBe(200);
    expect(res.body[0].visibleTillIds).toEqual([1, 2]);
  });

  it('GET list passes an already-parsed array through unchanged', async () => {
    mockedDb.category.findMany.mockResolvedValue([
      { id: 1, name: 'Wine', visibleTillIds: [3], sortOrder: 0 },
    ] as any);

    const res = await request(app).get('/api/categories');

    expect(res.status).toBe(200);
    expect(res.body[0].visibleTillIds).toEqual([3]);
  });

  it('POST stores an incoming JSON-encoded array as a parsed array', async () => {
    mockedDb.category.findFirst.mockResolvedValue(null as any); // no max sortOrder, no duplicate
    mockedDb.category.create.mockResolvedValue({
      id: 5, name: 'QA Cat', visibleTillIds: [1, 2], sortOrder: 0,
    } as any);

    const res = await request(app).post('/api/categories').send({ name: 'QA Cat', visibleTillIds: '[1,2]' });

    expect(res.status).toBe(201);
    expect(mockedDb.category.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ visibleTillIds: [1, 2] }) })
    );
    expect(res.body.visibleTillIds).toEqual([1, 2]);
  });

  it('POST rejects a non-array visibleTillIds with 400 and creates nothing', async () => {
    const res = await request(app).post('/api/categories').send({ name: 'QA Cat', visibleTillIds: 'not-json' });

    expect(res.status).toBe(400);
    expect(mockedDb.category.create).not.toHaveBeenCalled();
  });

  it('POST rejects a duplicate name with 409', async () => {
    mockedDb.category.findFirst.mockResolvedValue({ id: 2 } as any); // duplicate hit

    const res = await request(app).post('/api/categories').send({ name: 'Wine' });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('errors:categories.duplicateName');
    expect(mockedDb.category.create).not.toHaveBeenCalled();
  });

  it('PUT rejects renaming to another category\'s name with 409', async () => {
    mockedDb.category.findFirst.mockResolvedValue({ id: 2 } as any); // duplicate hit

    const res = await request(app).put('/api/categories/1').send({ name: 'Wine' });

    expect(res.status).toBe(409);
    expect(mockedDb.category.update).not.toHaveBeenCalled();
  });
});
