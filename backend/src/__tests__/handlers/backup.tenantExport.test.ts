import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { backupRouter } from '../../handlers/backup';
import { prisma } from '../../prisma';
import { runAsTenant } from '../../services/tenantContext';

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 5, username: 'admin', role: 'ADMIN' };
    next();
  },
}));

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  isAdminRole: (role: string | undefined) => role === 'ADMIN' || role === 'Admin',
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

const TENANT_PUB = '77777777-7777-4777-8777-777777777777';

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string, _opts?: any) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/backup', backupRouter);

describe('GET /api/backup/local/tenant-export — cloud-mode manual backup', () => {
  const prevCloudMode = process.env.CLOUD_MODE;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.CLOUD_MODE = '1';
    delete process.env.DATABASE_URL;
    // tenant-export resolves the tenant row for the filename's publicId
    mockedPrisma.tenant.findUnique.mockResolvedValue({ id: 7, publicId: TENANT_PUB } as any);
  });

  afterAll(() => {
    if (prevCloudMode === undefined) delete process.env.CLOUD_MODE;
    else process.env.CLOUD_MODE = prevCloudMode;
  });

  it('returns 200 with tenant rows in cloud mode, tenant publicId in the filename', async () => {
    mockedPrisma.product.findMany.mockResolvedValue([{ id: 1, name: 'Espresso' }] as any);
    mockedPrisma.category.findMany.mockResolvedValue([{ id: 3, name: 'Bar' }] as any);

    // Tenant context comes from the request ALS in production; runAsTenant
    // simulates it so the filename proves which tenant was exported.
    const res = await runAsTenant(7, () =>
      request(app).get('/api/backup/local/tenant-export')
    );

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(
      new RegExp(`^attachment; filename=assopos-${TENANT_PUB}-\\d{8}-\\d{4}\\.json$`)
    );
    expect(res.body.product).toEqual([{ id: 1, name: 'Espresso' }]);
    expect(res.body.category).toEqual([{ id: 3, name: 'Bar' }]);
  });

  it('skips a failing model into _skipped instead of failing the export', async () => {
    mockedPrisma.product.findMany.mockRejectedValue(new Error('db down') as any);
    mockedPrisma.category.findMany.mockResolvedValue([{ id: 3 }] as any);

    const res = await runAsTenant(7, () =>
      request(app).get('/api/backup/local/tenant-export')
    );

    expect(res.status).toBe(200);
    expect(res.body._skipped).toContain('product');
    expect(res.body.category).toEqual([{ id: 3 }]);
  });

  it('keeps the whole-DB /local dump 501-gated in cloud mode', async () => {
    const res = await request(app).post('/api/backup/local');
    expect(res.status).toBe(501);
  });

  it('lifts the gate when CLOUD_MODE is off (per-request read)', async () => {
    delete process.env.CLOUD_MODE;
    // No DATABASE_URL in the test env → the dump itself 500s, which proves the
    // request reached the route instead of the 501 cloud-mode gate.
    const res = await request(app).post('/api/backup/local');
    expect(res.status).toBe(500);
  });
});
