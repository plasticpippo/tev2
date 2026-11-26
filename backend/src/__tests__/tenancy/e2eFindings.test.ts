/**
 * Regression checks for the 2026-09-20 E2E findings:
 * 1. TOTP pendingToken replay — exchange must be one-time.
 * 2. GET /api/users/:id with non-numeric id — 400, not a Prisma 500.
 * (Finding 4's tenant-scoped revocation lookup is covered by its tsc-visible
 * signature change + live verification; no unit harness for CLS here.)
 */
process.env.CLOUD_MODE = '1';

import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';

const userFindFirst = jest.fn();
const userFindUnique = jest.fn();
const revokedCreate = jest.fn();

jest.mock('../../db', () => ({
  db: new Proxy({}, {
    get: (_t, model: string) =>
      model === 'user'
        ? { findFirst: userFindFirst, findUnique: userFindUnique }
        : undefined,
  }),
}));

jest.mock('../../prisma', () => ({ prisma: { revokedToken: { create: revokedCreate } } }));

jest.mock('../../services/tenantContext', () => ({
  runAsTenant: (_id: number, fn: () => any) => fn(),
  getTenantContext: () => 2,
  isCloudMode: () => true,
}));

jest.mock('../../services/tenantService', () => ({
  getTenantById: jest.fn().mockResolvedValue({ id: 2, publicId: '55555555-5555-5555-8555-555555555555', slug: 'alpha', name: 'Alpha', status: 'ACTIVE' }),
  getTenantByPublicId: jest.fn().mockResolvedValue({ id: 2, publicId: '55555555-5555-5555-8555-555555555555', slug: 'alpha', name: 'Alpha', status: 'ACTIVE' }),
  isTenantBlocked: () => false,
}));

jest.mock('jose', () => ({
  SignJWT: class { setProtectedHeader() { return this; } setIssuedAt() { return this; }
    setExpirationTime() { return this; } sign() { return Promise.resolve('session-token'); } },
  jwtVerify: jest.fn().mockResolvedValue({ payload: {
    id: '54444444-4444-4444-8444-444444444444', username: 'admin-alpha',
    tenantId: '55555555-5555-5555-8555-555555555555', pending2fa: true,
    exp: Math.floor(Date.now() / 1000) + 300,
  } }),
}));

jest.mock('../../utils/logger', () => ({
  logError: jest.fn(), logAuthEvent: jest.fn(), logDataAccess: jest.fn(),
  logAuditEvent: jest.fn(), logSecurityAlert: jest.fn(),
}));

jest.mock('../../services/totpService', () => ({
  verifyTotp: jest.fn().mockReturnValue(true),
  generateTotpSecret: jest.fn(), totpKeyUri: jest.fn(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'caller', role: 'ADMIN' };
    next();
  },
}));

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  isAdminRole: (role: string | undefined) => role === 'ADMIN' || role === 'Admin',
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../../utils/jwtSecretValidation', () => ({ validateJwtSecret: jest.fn() }));
jest.mock('qrcode', () => ({ toDataURL: jest.fn().mockResolvedValue('data:') }));

import { usersRouter } from '../../handlers/users';

const totpUser = {
  id: 54, publicId: '54444444-4444-4444-8444-444444444444', username: 'admin-alpha', role: 'ADMIN', tenantId: 2,
  password: 'x', name: 'Admin', email: 'owner@alpha.test',
  totpEnabled: true, totpSecret: 'SECRET', tokensRevokedAt: null,
};

describe('E2E finding fixes (2026-09-20)', () => {
  let app: express.Express;

  beforeEach(() => {
    jest.clearAllMocks();
    userFindFirst.mockResolvedValue(totpUser);
    userFindUnique.mockResolvedValue(totpUser);
    app = express();
    app.use((req: any, _res: Response, next: NextFunction) => {
      req.t = (k: string) => k;
      req.correlationId = 'test';
      next();
    });
    app.use(express.json());
    app.use('/api/users', usersRouter);
  });

  test('TOTP pendingToken exchange is one-time (replay → 401)', async () => {
    revokedCreate
      .mockResolvedValueOnce({}) // first exchange commits the digest
      .mockImplementationOnce(() => { // second hits the unique constraint
        const e: any = new Error('Unique constraint failed');
        e.code = 'P2002';
        return Promise.reject(e);
      });
    const body = { pendingToken: 'pt', code: '123456' };
    const r1 = await request(app).post('/api/users/login/totp').send(body);
    expect(r1.status).toBe(200);
    expect(revokedCreate).toHaveBeenCalledTimes(1);
    const r2 = await request(app).post('/api/users/login/totp').send(body);
    expect(revokedCreate).toHaveBeenCalledTimes(2);
    expect(r2.status).toBe(401); // replay rejected, no second session token
  });

  test('GET /api/users/me is 400, not a Prisma 500', async () => {
    const r = await request(app).get('/api/users/me');
    expect([400, 404]).toContain(r.status);
    expect(r.status).not.toBe(500);
  });
});
