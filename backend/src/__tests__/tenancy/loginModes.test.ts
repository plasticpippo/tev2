/**
 * Staff login modes: rate-limit split, ownerTokenDays, PIN mode,
 * USER_LIST mode (+ staff-list endpoint), mode enforcement.
 * Follows e2eFindings.test.ts mocking patterns.
 */
process.env.CLOUD_MODE = '1';

import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';

// In-memory limiter buckets persist across tests in one process — reset them
// per test by clearing the module's store through a fresh import is not
// possible, so tests keep each bucket under its limit or use distinct IPs.
jest.mock('express-rate-limit', () => {
  const actual = jest.requireActual('express-rate-limit');
  const stores: any[] = [];
  (globalThis as any).__rlStores = stores;
  return {
    __esModule: true,
    rateLimit: (opts: any) => {
      const store = new (actual.MemoryStore as any)();
      stores.push(store);
      return actual.rateLimit({ ...opts, store });
    },
  };
});

const resetRateLimitStores = () =>
  (globalThis as any).__rlStores?.forEach((s: any) => s.resetAll?.());

const userFindFirst = jest.fn();
const userFindUnique = jest.fn();
const userFindMany = jest.fn();
const settingsFindUnique = jest.fn();

jest.mock('../../db', () => ({
  db: new Proxy({}, {
    get: (_t, model: string) =>
      model === 'user'
        ? { findFirst: userFindFirst, findUnique: userFindUnique, findMany: userFindMany }
        : undefined,
  }),
}));

jest.mock('../../prisma', () => ({
  prisma: {
    user: { findFirst: userFindFirst },
    settings: { findUnique: settingsFindUnique },
    revokedToken: { create: jest.fn() },
  },
}));

jest.mock('../../services/tenantContext', () => ({
  runAsTenant: (_id: number, fn: () => any) => fn(),
  getTenantContext: () => 2,
  isCloudMode: () => true,
}));

jest.mock('../../services/tenantService', () => ({
  getTenantById: jest.fn().mockResolvedValue({ id: 2, publicId: '55555555-5555-5555-8555-555555555555', slug: 'alpha', name: 'Alpha', status: 'ACTIVE' }),
  getTenantByPublicId: jest.fn().mockResolvedValue({ id: 2, publicId: '55555555-5555-5555-8555-555555555555', slug: 'alpha', name: 'Alpha', status: 'ACTIVE' }),
  // Mirror of the real predicate (tenantService.ts): null/missing tenant and
  // DISABLED and expired accessUntil are all "blocked".
  isTenantBlocked: (t: any) =>
    !t || t.status === 'DISABLED' || (t.accessUntil != null && t.accessUntil.getTime() <= Date.now()),
}));

// Real SignJWT would mint real tokens; we only care about the DURATION passed
// to setExpirationTime, so capture it and return a fake token. Payloads are
// captured too (contract test d: session JWT carries string publicIds).
const expirationTimes: string[] = [];
const jwtPayloads: any[] = [];
jest.mock('jose', () => ({
  SignJWT: class {
    constructor(private _payload: any) { jwtPayloads.push(_payload); }
    setProtectedHeader() { return this; }
    setIssuedAt() { return this; }
    setExpirationTime(t: string) { expirationTimes.push(t); return this; }
    sign() { return Promise.resolve('session-token'); }
  },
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
import { comparePassword } from '../../utils/password';
import { recordPinFailure } from '../../services/pinLockout';
import { hashPassword } from '../../utils/password';
import { getTenantById } from '../../services/tenantService';

jest.mock('../../utils/password', () => ({
  hashPassword: jest.fn().mockResolvedValue('hashed'),
  comparePassword: jest.fn().mockResolvedValue(true),
  needsRehash: jest.fn().mockReturnValue(false),
}));

const staffUser = (over: Partial<Record<string, any>> = {}) => ({
  id: 10, publicId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'maria', name: 'Maria',
  role: 'Cashier', tenantId: 2,
  password: 'hash', email: null, totpEnabled: false, totpSecret: null,
  tokensRevokedAt: null, pin: null, ...over,
});

const adminUser = (over: Partial<Record<string, any>> = {}) => ({
  id: 54, publicId: '54444444-4444-4444-8444-444444444444', username: 'admin-alpha', name: 'Admin',
  role: 'ADMIN', tenantId: 2,
  password: 'hash', email: 'owner@alpha.test', totpEnabled: false, totpSecret: null,
  tokensRevokedAt: null, pin: null, ...over,
});

describe('staff login modes', () => {
  let app: express.Express;

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitStores();
    expirationTimes.length = 0;
    jwtPayloads.length = 0;
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PASSWORD', ownerTokenDays: 1 });
    app = express();
    app.use((req: any, _res: Response, next: NextFunction) => {
      req.t = (k: string) => k;
      req.correlationId = 'test';
      req.tenantId = 2;
      req.tenant = { id: 2, publicId: '55555555-5555-5555-8555-555555555555', slug: 'alpha', name: 'Alpha', status: 'ACTIVE' };
      next();
    });
    app.use(express.json());
    app.use('/api/users', usersRouter);
  });

  // ------------------------------------------------------------- rate split
  test('rate split: 11th email (owner) login within window → 429, username not blocked', async () => {
    userFindFirst.mockResolvedValue(null);
    (comparePassword as jest.Mock).mockResolvedValue(false);

    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const r = await request(app).post('/api/users/login')
        .send({ username: 'owner@alpha.test', password: 'whatever-long-enough' });
      lastStatus = r.status;
    }
    expect(lastStatus).toBe(429); // owner bucket: max 10 / 15min per IP

    // A username login from the same IP must NOT be blocked (staff bucket)
    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', password: 'whatever-long-enough' });
    expect(r.status).not.toBe(429);
  });

  test('rate split: username logins tolerate 11+ attempts within window', async () => {
    userFindFirst.mockResolvedValue(null);
    (comparePassword as jest.Mock).mockResolvedValue(false);

    let lastStatus = 0;
    for (let i = 0; i < 12; i++) {
      const r = await request(app).post('/api/users/login')
        .send({ username: 'maria', password: 'whatever-long-enough' });
      lastStatus = r.status;
    }
    expect(lastStatus).not.toBe(429);
  });

  // ---------------------------------------------------------- token duration
  test('token duration: ownerTokenDays=7 → email login JWT exp is 7d', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PASSWORD', ownerTokenDays: 7 });
    userFindFirst.mockResolvedValue(adminUser({ password: 'hash' }));
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'owner@alpha.test', password: 'a-long-password' });
    expect(r.status).toBe(200);
    expect(expirationTimes[expirationTimes.length - 1]).toBe('7d');
  });

  test('token duration: staff login stays 24h even with ownerTokenDays=7', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PASSWORD', ownerTokenDays: 7 });
    userFindFirst.mockResolvedValue(staffUser());
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', password: 'a-long-password' });
    expect(r.status).toBe(200);
    expect(expirationTimes[expirationTimes.length - 1]).toBe('24h');
  });

  test('blocked tenant owner: DISABLED tenant email login → generic 401, password never compared, no token', async () => {
    userFindFirst.mockResolvedValue(adminUser());
    (getTenantById as jest.Mock).mockResolvedValueOnce({
      id: 2, slug: 'alpha', name: 'Alpha', status: 'DISABLED', accessUntil: null,
    });
    (comparePassword as jest.Mock).mockResolvedValue(false);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'owner@alpha.test', password: 'a-long-password' });

    // Indistinguishable from a wrong-password rejection (no tenant-status hint).
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'auth.invalidCredentials' });
    // Only the timing-equalization dummy hash was touched — the owner's real
    // hash ('hash') was never compared, so validity never confirmed.
    const compares = (comparePassword as jest.Mock).mock.calls;
    expect(compares).toHaveLength(1);
    expect(compares[0][1]).not.toBe('hash');
    // No session (or pending-2FA) token minted.
    expect(expirationTimes).toHaveLength(0);
    expect(r.body.token).toBeUndefined();
  });

  // --------------------------------------------------------------- PIN mode
  test('PIN mode: staff + correct pin → 200', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockImplementation(
      async (plain: string) => plain === '1234');

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', pin: '1234', mode: 'PIN' });
    expect(r.status).toBe(200);
    expect(r.body.username).toBe('maria');
    expect(JSON.stringify(r.body)).not.toContain('pin-hash');
    expect(expirationTimes[expirationTimes.length - 1]).toBe('24h');
  });

  test('PIN mode: staff password attempt → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ pin: 'pin-hash' }));

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', password: 'a-long-password', mode: 'PIN' });
    expect(r.status).toBe(401);
  });

  test('PIN mode: ADMIN never pin-logins → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(adminUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'admin-alpha', pin: '1234', mode: 'PIN' });
    expect(r.status).toBe(401);
    expect(r.body.token).toBeUndefined();
  });

  test('PIN mode: staff with no PIN set → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ pin: null }));

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', pin: '1234', mode: 'PIN' });
    expect(r.status).toBe(401);
  });

  test('PIN lockout: locked account → 401 before the PIN compare, no token', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ id: 77, pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockImplementation(
      async (plain: string) => plain === '1234');
    // Distinct userId so the shared in-memory store doesn't leak into neighbours.
    for (let i = 0; i < 5; i++) recordPinFailure(77, 2);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', pin: '1234', mode: 'PIN' });
    // Indistinguishable from a wrong-PIN rejection (no lock hint).
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'auth.invalidCredentials' });
    // Real pin hash never compared — only the timing-equalization dummy.
    const compares = (comparePassword as jest.Mock).mock.calls;
    expect(compares).toHaveLength(1);
    expect(compares[0][1]).not.toBe('pin-hash');
    expect(expirationTimes).toHaveLength(0);
  });

  // --------------------------------------------------------------- USER_LIST
  test('USER_LIST: listLogin for Cashier → 200, no password needed', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser());

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', listLogin: true, mode: 'USER_LIST' });
    expect(r.status).toBe(200);
    expect(r.body.username).toBe('maria');
    expect(expirationTimes[expirationTimes.length - 1]).toBe('24h');
  });

  test('USER_LIST: listLogin by userId (FE grid path — no username sent)', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser());

    const r = await request(app).post('/api/users/login')
      .send({ userId: staffUser().publicId, listLogin: true, mode: 'USER_LIST' });
    expect(r.status).toBe(200);
    expect(r.body.username).toBe('maria');
    // lookup went through the PUBLIC id, scoped to the tenant
    expect(userFindFirst).toHaveBeenCalledWith({ where: { tenantId: 2, publicId: staffUser().publicId } });
  });

  test('USER_LIST: listLogin by a FOREIGN publicId → 401 (contract test b)', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    // tenant-scoped lookup finds nothing for another tenant's publicId
    userFindFirst.mockResolvedValue(null);

    const r = await request(app).post('/api/users/login')
      .send({ userId: '99999999-9999-4999-8999-999999999999', listLogin: true, mode: 'USER_LIST' });
    expect(r.status).toBe(401);
    expect(r.body.token).toBeUndefined();
  });

  test('USER_LIST: listLogin by legacy NUMERIC userId → 400 (fail closed)', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });

    const r = await request(app).post('/api/users/login')
      .send({ userId: 10, listLogin: true, mode: 'USER_LIST' });
    expect(r.status).toBe(400);
    expect(userFindFirst).not.toHaveBeenCalled();
  });

  test('USER_LIST: listLogin by userId of ADMIN → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue({ ...staffUser(), role: 'ADMIN' });

    const r = await request(app).post('/api/users/login')
      .send({ userId: staffUser().publicId, listLogin: true, mode: 'USER_LIST' });
    expect(r.status).toBe(401);
  });

  test('USER_LIST: listLogin for ADMIN → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(adminUser());

    const r = await request(app).post('/api/users/login')
      .send({ username: 'admin-alpha', listLogin: true, mode: 'USER_LIST' });
    expect(r.status).toBe(401);
  });

  test('USER_LIST: request without listLogin flag → 401 (password-style attempt denied)', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser());

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', password: 'a-long-password', mode: 'USER_LIST' });
    expect(r.status).toBe(401);
  });

  // ---------------------------------------------------------- USER_LIST_PIN
  test('USER_LIST_PIN: listLogin + userId + correct PIN → 200', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST_PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockImplementation(
      async (plain: string) => plain === '1234');

    const r = await request(app).post('/api/users/login')
      .send({ userId: staffUser().publicId, pin: '1234', listLogin: true, mode: 'USER_LIST_PIN' });
    expect(r.status).toBe(200);
    expect(r.body.username).toBe('maria');
    expect(expirationTimes[expirationTimes.length - 1]).toBe('24h');
  });

  test('USER_LIST_PIN: wrong PIN → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST_PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockResolvedValue(false);

    const r = await request(app).post('/api/users/login')
      .send({ userId: staffUser().publicId, pin: '9999', listLogin: true, mode: 'USER_LIST_PIN' });
    expect(r.status).toBe(401);
  });

  test('USER_LIST_PIN: no PIN sent (tap-only attempt) → 400 missing credentials', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST_PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ userId: staffUser().publicId, listLogin: true, mode: 'USER_LIST_PIN' });
    expect(r.status).toBe(400);
  });

  test('USER_LIST_PIN: ADMIN tapped + PIN → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST_PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(adminUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ userId: adminUser().publicId, pin: '1234', listLogin: true, mode: 'USER_LIST_PIN' });
    expect(r.status).toBe(401);
  });

  test('USER_LIST_PIN: staff with no PIN set → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST_PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser({ pin: null }));

    const r = await request(app).post('/api/users/login')
      .send({ userId: staffUser().publicId, pin: '1234', listLogin: true, mode: 'USER_LIST_PIN' });
    expect(r.status).toBe(401);
  });

  test('staff-list endpoint: returns {id,name,role} only, excludes admins and emails', async () => {
    userFindMany.mockResolvedValue([
      { publicId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Maria', role: 'Cashier' },
      { publicId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Luca', role: 'ADMIN' },
      { publicId: '54444444-4444-4444-8444-444444444444', name: 'Owner', role: 'Admin' },
    ]);

    const r = await request(app).get('/api/users/staff-list');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Maria', role: 'Cashier' },
    ]);
    // Contract test (a): ids are PUBLIC UUID strings, not numbers.
    for (const row of r.body) {
      expect(typeof row.id).toBe('string');
      expect(row.id).toMatch(/^[0-9a-fA-F-]{36}$/);
    }
    const bodyStr = JSON.stringify(r.body);
    expect(bodyStr.toLowerCase()).not.toContain('@');   // no emails
    expect(bodyStr.toLowerCase()).not.toContain('pin'); // no pins
    expect(bodyStr.toLowerCase()).not.toContain('password');
  });

  // Contract test (d): session JWT claims carry PUBLIC ids (strings), both for
  // the user (id) and the tenant (tenantId) — decoded from the minted payload.
  test('session JWT payload has string publicId user + tenant claims (contract test d)', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PASSWORD', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser());
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', password: 'a-long-password' });
    expect(r.status).toBe(200);

    const sessionPayload = jwtPayloads[jwtPayloads.length - 1];
    expect(typeof sessionPayload.id).toBe('string');
    expect(sessionPayload.id).toBe(staffUser().publicId);
    expect(typeof sessionPayload.tenantId).toBe('string');
    expect(sessionPayload.tenantId).toBe('55555555-5555-5555-8555-555555555555');
    // internal Int ids never leak into claims
    expect(sessionPayload.tenantId).not.toBe(2);
  });

  // -------------------------------------------------------- mode enforcement
  test('mode enforcement: PIN login attempted while tenant mode=PASSWORD → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PASSWORD', ownerTokenDays: 1 });

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', pin: '1234', mode: 'PIN' });
    expect(r.status).toBe(401);
    expect(userFindFirst).not.toHaveBeenCalled();
  });

  test('legacy login without mode field still works in PASSWORD mode', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PASSWORD', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser());
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', password: 'a-long-password' });
    expect(r.status).toBe(200);
  });

  test('owner email login unaffected by staffLoginMode=PIN (no mode sent)', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(adminUser());
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/login')
      .send({ username: 'owner@alpha.test', password: 'a-long-password' });
    expect(r.status).toBe(200);
  });
});

// keep the import used (tsc noUnusedLocals safety)
void hashPassword;
