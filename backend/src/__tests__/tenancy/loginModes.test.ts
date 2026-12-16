/**
 * Staff login modes: rate-limit split, ownerTokenDays, PIN mode,
 * legacy USER_LIST/USER_LIST_PIN stored-value mapping, mode enforcement.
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
  // Header-aware stand-in for the real authenticateToken: no Bearer → 401
  // (tokenless listLogin / staff-list must never pass); a token whose tenant
  // claim (x-test-token-tenant) differs from the request tenant → 401.
  authenticateToken: (req: Request, res: Response, next: NextFunction) => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'errors.auth.noTokenProvided' });
    }
    const claim = req.headers['x-test-token-tenant'];
    if (claim && claim !== (req as any).tenant?.publicId) {
      return res.status(401).json({ error: 'errors.auth.invalidOrExpiredToken' });
    }
    (req as any).user = { id: 54, publicId: '54444444-4444-4444-8444-444444444444', username: 'caller', role: 'ADMIN' };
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

  test('staff login: 6th attempt with the same username within window → 429', async () => {
    userFindFirst.mockResolvedValue(null);
    (comparePassword as jest.Mock).mockResolvedValue(false);

    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      const r = await request(app).post('/api/users/login')
        .send({ username: 'maria', password: 'whatever-long-enough' });
      lastStatus = r.status;
    }
    expect(lastStatus).toBe(429); // staff bucket: max 5 / 15min per ip+username
  });

  test('username spraying: 31 distinct usernames → per-IP cap (30) blocks the 31st', async () => {
    userFindFirst.mockResolvedValue(null);
    (comparePassword as jest.Mock).mockResolvedValue(false);

    // Every username gets its own fresh ip+username bucket, so the 429 can
    // only come from the overall per-IP limiter (STAFF_LOGIN_IP_MAX=30).
    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      const r = await request(app).post('/api/users/login')
        .send({ username: `spray${i}`, password: 'whatever-long-enough' });
      lastStatus = r.status;
    }
    expect(lastStatus).toBe(429);
  });

  test('a 429 login response carries RateLimit standard headers', async () => {
    userFindFirst.mockResolvedValue(null);
    (comparePassword as jest.Mock).mockResolvedValue(false);

    let last: any = null;
    for (let i = 0; i < 6; i++) {
      last = await request(app).post('/api/users/login')
        .send({ username: 'maria', password: 'whatever-long-enough' });
    }
    expect(last.status).toBe(429);
    expect(last.headers['ratelimit-limit']).toBeDefined();
    expect(last.headers['ratelimit-remaining']).toBe('0');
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
    expect(r.body).toEqual({ error: 'errors:auth.invalidCredentials' });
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
    expect(r.body).toEqual({ error: 'errors:auth.invalidCredentials' });
    // Real pin hash never compared — only the timing-equalization dummy.
    const compares = (comparePassword as jest.Mock).mock.calls;
    expect(compares).toHaveLength(1);
    expect(compares[0][1]).not.toBe('pin-hash');
    expect(expirationTimes).toHaveLength(0);
  });

  // ------------------------- tap-to-login (USER_LIST / USER_LIST_PIN, gated)
  test('USER_LIST tenant: plain password login (mode PASSWORD) → 401 (mode mismatch)', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValue(staffUser());

    const r = await request(app).post('/api/users/login')
      .send({ username: 'maria', password: 'a-long-password', mode: 'PASSWORD' });
    expect(r.status).toBe(401);
    expect(r.body.token).toBeUndefined();
  });

  test('listLogin without a Bearer token → 401, never a session', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });

    const r = await request(app).post('/api/users/login')
      .send({ listLogin: true, userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', mode: 'USER_LIST' });
    expect(r.status).toBe(401);
    expect(r.body.token).toBeUndefined();
    expect(expirationTimes).toHaveLength(0);
  });

  test('USER_LIST listLogin with valid same-tenant token → 200 session', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });
    // 1st lookup: the unlocker (admin, from the token); 2nd: the tapped staff.
    userFindFirst.mockResolvedValueOnce(adminUser()).mockResolvedValueOnce(staffUser());

    const r = await request(app).post('/api/users/login')
      .set('Authorization', 'Bearer unlock-token')
      .send({ listLogin: true, userId: staffUser().publicId, mode: 'USER_LIST' });
    expect(r.status).toBe(200);
    expect(r.body.username).toBe('maria');
    expect(r.body.token).toBe('session-token');
    expect(expirationTimes[expirationTimes.length - 1]).toBe('24h');
  });

  test('listLogin with a cross-tenant token → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST', ownerTokenDays: 1 });

    const r = await request(app).post('/api/users/login')
      .set('Authorization', 'Bearer other-tenant-token')
      .set('x-test-token-tenant', '99999999-9999-4999-8999-999999999999')
      .send({ listLogin: true, userId: staffUser().publicId, mode: 'USER_LIST' });
    expect(r.status).toBe(401);
    expect(userFindFirst).not.toHaveBeenCalled();
  });

  test('USER_LIST_PIN wrong PIN with valid token → 401', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST_PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValueOnce(adminUser()).mockResolvedValueOnce(staffUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockImplementation(
      async (plain: string) => plain === '1234');

    const r = await request(app).post('/api/users/login')
      .set('Authorization', 'Bearer unlock-token')
      .send({ listLogin: true, userId: staffUser().publicId, mode: 'USER_LIST_PIN', pin: '9999' });
    expect(r.status).toBe(401);
    expect(r.body.token).toBeUndefined();
    expect(expirationTimes).toHaveLength(0);
  });

  test('USER_LIST_PIN correct PIN with valid token → 200 session', async () => {
    settingsFindUnique.mockResolvedValue({ staffLoginMode: 'USER_LIST_PIN', ownerTokenDays: 1 });
    userFindFirst.mockResolvedValueOnce(adminUser()).mockResolvedValueOnce(staffUser({ pin: 'pin-hash' }));
    (comparePassword as jest.Mock).mockImplementation(
      async (plain: string) => plain === '1234');

    const r = await request(app).post('/api/users/login')
      .set('Authorization', 'Bearer unlock-token')
      .send({ listLogin: true, userId: staffUser().publicId, mode: 'USER_LIST_PIN', pin: '1234' });
    expect(r.status).toBe(200);
    expect(r.body.username).toBe('maria');
    expect(expirationTimes[expirationTimes.length - 1]).toBe('24h');
  });

  test('staff-list: 401 without a token — no staff data to unauthenticated callers', async () => {
    const r = await request(app).get('/api/users/staff-list');
    expect(r.status).toBe(401);
    expect(userFindMany).not.toHaveBeenCalled();
  });

  test('staff-list: 401 with a cross-tenant token', async () => {
    const r = await request(app).get('/api/users/staff-list')
      .set('Authorization', 'Bearer other-tenant-token')
      .set('x-test-token-tenant', '99999999-9999-4999-8999-999999999999');
    expect(r.status).toBe(401);
    expect(userFindMany).not.toHaveBeenCalled();
  });

  test('staff-list: 200 with a same-tenant token, non-admins only, minimal fields', async () => {
    userFindMany.mockResolvedValue([
      { publicId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Maria', role: 'Cashier' },
      { publicId: '54444444-4444-4444-8444-444444444444', name: 'Admin', role: 'ADMIN' },
    ]);

    const r = await request(app).get('/api/users/staff-list')
      .set('Authorization', 'Bearer unlock-token');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Maria', role: 'Cashier' },
    ]);
  });

  // --------------------------------------------------- manager unlock
  test('unlock as non-admin (Cashier) → generic 401, no token', async () => {
    userFindFirst.mockResolvedValue(staffUser()); // role Cashier
    (comparePassword as jest.Mock).mockResolvedValue(true); // even a VALID password

    const r = await request(app).post('/api/users/unlock')
      .send({ username: 'maria', password: 'a-long-password' });
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'errors:auth.invalidCredentials' });
    expect(expirationTimes).toHaveLength(0);
  });

  test('unlock as admin with correct password → 200 with a token', async () => {
    userFindFirst.mockResolvedValue(adminUser());
    (comparePassword as jest.Mock).mockResolvedValue(true);

    const r = await request(app).post('/api/users/unlock')
      .send({ username: 'admin-alpha', password: 'a-long-password' });
    expect(r.status).toBe(200);
    expect(r.body.token).toBe('session-token');
  });

  test('unlock with wrong password → generic 401', async () => {
    userFindFirst.mockResolvedValue(adminUser());
    (comparePassword as jest.Mock).mockResolvedValue(false);

    const r = await request(app).post('/api/users/unlock')
      .send({ username: 'admin-alpha', password: 'a-wrong-password' });
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'errors:auth.invalidCredentials' });
    expect(expirationTimes).toHaveLength(0);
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
