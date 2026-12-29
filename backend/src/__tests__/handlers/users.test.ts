import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { usersRouter } from '../../handlers/users';
import { prisma } from '../../prisma';
import * as passwordUtils from '../../utils/password';
import * as tokenBlacklistService from '../../services/tokenBlacklistService';
import { anonymizeUser } from '../../services/erasureService';

jest.mock('../../services/erasureService', () => ({
  anonymizeUser: jest.fn(),
  // Same predicate as the real helper (the module is mocked to keep its db imports out).
  isErasedEmail: (email: string | null | undefined) => !!email && email.endsWith('@erased.invalid'),
}));

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

// db stays the REAL tenant-scoped proxy (it wraps the mocked prisma above).

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'caller', role: currentCallerRole };
    next();
  },
}));

// Role of the (mocked) authenticated caller per test
let currentCallerRole = 'ADMIN';

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  isAdminRole: (role: string | undefined) => role === 'ADMIN' || role === 'Admin',
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  // Same whitelist as the real middleware (role-sending tests hit this).
  isValidRole: (role: unknown) =>
    typeof role === 'string' && ['ADMIN', 'CASHIER', 'Admin', 'Cashier', 'MANAGER'].includes(role),
}));

jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;
const realCompare = jest.requireActual('../../utils/password');

const PUB1 = '11111111-1111-4111-8111-111111111111';
const PUB2 = '22222222-2222-4222-8222-222222222222';

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string, _opts?: any) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/users', usersRouter);

describe('POST /api/users/login — timing equalization (item 17)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('runs a bcrypt compare (dummy hash) for unknown users and still 401s', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue(null);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(false);

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'ghost', password: 'whatever' });

    expect(res.status).toBe(401);
    expect(compareSpy).toHaveBeenCalledTimes(1);
    compareSpy.mockRestore();
  });
});

describe('POST /api/users/login — lazy password rehash', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const costTenHash = '$2a$10$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ012345';

  it('rehashes and persists when the stored hash is below the current cost', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: 7, username: 'alice', role: 'ADMIN', password: costTenHash } as any);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(true);
    const hashSpy = jest.spyOn(realCompare, 'hashPassword').mockResolvedValue('$2a$12$newhash');
    const updateSpy = mockedPrisma.user.update.mockResolvedValue({} as any);

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'alice', password: 'correct-password' });

    expect(res.status).toBe(200);
    // toUserDTO must normalize the raw DB 'ADMIN' to the frontend's 'Admin'.
    expect(res.body.role).toBe('Admin');
    expect(updateSpy).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { password: '$2a$12$newhash' },
    });
    compareSpy.mockRestore();
    hashSpy.mockRestore();
  });

  it('does not rehash when the stored hash is already at the current cost', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: 7, username: 'bob', role: 'ADMIN', password: '$2a$12$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ012' } as any);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(true);
    const updateSpy = mockedPrisma.user.update.mockResolvedValue({} as any);

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'bob', password: 'correct-password' });

    expect(res.status).toBe(200);
    expect(updateSpy).not.toHaveBeenCalled();
    compareSpy.mockRestore();
  });

  it('login still succeeds when the rehash update throws', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: 7, username: 'carol', role: 'ADMIN', password: costTenHash } as any);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(true);
    const hashSpy = jest.spyOn(realCompare, 'hashPassword').mockResolvedValue('$2a$12$newhash');
    mockedPrisma.user.update.mockRejectedValue(new Error('db down'));

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'carol', password: 'correct-password' });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    compareSpy.mockRestore();
    hashSpy.mockRestore();
  });
});

describe('PUT /api/users/:id — password policy (item 16)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'CASHIER';
    // No tenant settings row → policy falls back to defaults (min 12).
    mockedPrisma.settings.findUnique.mockResolvedValue(null);
  });

  it('rejects a short new password (min 12)', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 1, publicId: PUB1 } as any);
    const res = await request(app)
      .put(`/api/users/${PUB1}`)
      .send({ password: 'short' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/12/);
  });

  it('requires currentPassword for non-admin self password change', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 1, publicId: PUB1, password: 'hash' } as any);

    const res = await request(app)
      .put(`/api/users/${PUB1}`)
      .send({ password: 'a-valid-long-password' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/currentPassword/);
  });

  it('revokes all existing tokens when an admin resets a password', async () => {
    currentCallerRole = 'ADMIN';
    const revokeSpy = jest.spyOn(tokenBlacklistService, 'revokeAllUserTokens').mockResolvedValue();
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 2, publicId: PUB2, role: 'CASHIER' } as any);
    mockedPrisma.user.update.mockResolvedValue({ id: 2, username: 'bob', role: 'CASHIER' } as any);

    const res = await request(app)
      .put(`/api/users/${PUB2}`)
      .send({ password: 'a-valid-long-password' });

    expect(res.status).toBe(200);
    expect(revokeSpy).toHaveBeenCalledWith('2');
    revokeSpy.mockRestore();
  });

  it('revokes all existing tokens when an admin changes a role (new role = new session lifecycle)', async () => {
    currentCallerRole = 'ADMIN';
    const revokeSpy = jest.spyOn(tokenBlacklistService, 'revokeAllUserTokens').mockResolvedValue();
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 2, publicId: PUB2, role: 'CASHIER' } as any);
    mockedPrisma.user.update.mockResolvedValue({ id: 2, username: 'bob', role: 'ADMIN' } as any);

    const res = await request(app)
      .put(`/api/users/${PUB2}`)
      .send({ role: 'ADMIN' });

    expect(res.status).toBe(200);
    expect(revokeSpy).toHaveBeenCalledWith('2');
    revokeSpy.mockRestore();
  });
});

describe('DELETE + POST /api/users/:id(/anonymize) — GDPR erasure replaces hard delete', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'ADMIN';
    (anonymizeUser as jest.Mock).mockResolvedValue(undefined);
    mockedPrisma.user.count.mockResolvedValue(1);
  });

  it('rejects an admin erasing their own account (400, no erasure)', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 1, publicId: PUB1 } as any);
    const res = await request(app).delete(`/api/users/${PUB1}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('users.cannotDeleteSelf');
    expect(anonymizeUser).not.toHaveBeenCalled();
  });

  it('returns 204 and anonymizes (row stays) — no more user.delete, no Restrict-FK 500', async () => {
    // FK-referenced user: audit history, transactions... erasure never breaks an FK.
    mockedPrisma.user.findUnique.mockResolvedValue({
      id: 2, publicId: PUB2, username: 'bob', role: 'Cashier',
    } as any);

    const res = await request(app).delete(`/api/users/${PUB2}`);

    expect(res.status).toBe(204);
    expect(anonymizeUser).toHaveBeenCalledWith(expect.any(Number), 2, '1');
    expect(mockedPrisma.user.delete).not.toHaveBeenCalled();
  });

  it('POST /api/users/:id/anonymize erases with the same guards (204)', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 2, publicId: PUB2, role: 'Cashier' } as any);

    const res = await request(app).post(`/api/users/${PUB2}/anonymize`);

    expect(res.status).toBe(204);
    expect(anonymizeUser).toHaveBeenCalledWith(expect.any(Number), 2, '1');
  });

  it('refuses to erase the last remaining admin (400)', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 2, publicId: PUB2, role: 'Admin' } as any);
    mockedPrisma.user.count.mockResolvedValue(0);

    const res = await request(app).post(`/api/users/${PUB2}/anonymize`);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('users.cannotEraseLastAdmin');
    expect(anonymizeUser).not.toHaveBeenCalled();
  });

  it('numeric legacy id → 400 without touching the service', async () => {
    const res = await request(app).delete('/api/users/123');
    expect(res.status).toBe(400);
    expect(anonymizeUser).not.toHaveBeenCalled();
  });
});

describe('makePasswordSchema — per-tenant policy', () => {
  const { makePasswordSchema } = require('../../handlers/users');

  it('defaults to min 12 with no complexity when settings row is missing', () => {
    const schema = makePasswordSchema(null);
    expect(schema.safeParse('aaaaaaaaaaaa').success).toBe(true);
    expect(schema.safeParse('short').success).toBe(false);
  });

  it('enforces complexity toggles and names the failed rule', () => {
    const schema = makePasswordSchema({ passwordMinLength: 8, passwordRequireDigit: true, passwordRequireUppercase: true, passwordRequireSymbol: true });
    expect(schema.safeParse('Abcdef1!').success).toBe(true);
    const noDigit = schema.safeParse('Abcdefg!');
    expect(noDigit.success).toBe(false);
    expect(noDigit.error!.issues[0].message).toMatch(/digit/i);
  });

  it('clamps min length into 4-16', () => {
    expect(makePasswordSchema({ passwordMinLength: 100 }).safeParse('a'.repeat(16)).success).toBe(true);
    expect(makePasswordSchema({ passwordMinLength: 1 }).safeParse('abcd').success).toBe(true);
    expect(makePasswordSchema({ passwordMinLength: 1 }).safeParse('a').success).toBe(false);
  });
});

// Issue #6: GET /api/users must not leak usernames/emails to non-admins.
describe('GET /api/users — role-scoped DTO (issue 6)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'ADMIN';
  });

  const rows = [
    { id: 1, publicId: PUB1, name: 'Owner', username: 'owner', role: 'ADMIN', email: 'owner@x.com', totpEnabled: true, tokensRevokedAt: null },
    { id: 2, publicId: PUB2, name: 'Cass', username: 'cass', role: 'Cashier', email: 'cass@x.com', totpEnabled: false, tokensRevokedAt: null },
  ];

  it('cashier gets 200 with reference rows only (no username/email/totpEnabled/tokensRevokedAt)', async () => {
    currentCallerRole = 'CASHIER';
    mockedPrisma.user.findMany.mockResolvedValue(rows as any);

    const res = await request(app).get('/api/users');

    expect(res.status).toBe(200);
    for (const row of res.body) {
      // ids are PUBLIC UUID strings on the wire now
      expect(row).toEqual({ id: expect.any(String), name: expect.any(String) });
      expect(row.id).toMatch(/^[0-9a-fA-F-]{36}$/);
      expect(row).not.toHaveProperty('username');
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('totpEnabled');
      expect(row).not.toHaveProperty('tokensRevokedAt');
    }
  });

  it('admin gets 200 with the full DTO (username present)', async () => {
    mockedPrisma.user.findMany.mockResolvedValue(rows as any);

    const res = await request(app).get('/api/users');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].username).toBe('owner');
    expect(res.body[0].email).toBe('owner@x.com');
  });
});

// C1: anonymized (GDPR-erased) users stay in the DB as pseudonymous tombstones
// ('Deleted User' / erased_<uuid>) but must not appear in the management list.
describe('GET /api/users — hides anonymized users', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'ADMIN';
  });

  const erasedUser = {
    id: 3,
    publicId: '33333333-3333-4333-8333-333333333333',
    name: 'Deleted User',
    username: 'erased_fe6d80ce-3558-4ac2-b90c-9814cdec55f3',
    role: 'Cashier',
    email: 'erased_fe6d80ce-3558-4ac2-b90c-9814cdec55f3@erased.invalid',
    totpEnabled: false,
    tokensRevokedAt: null,
  };

  const liveRows = [
    { id: 1, publicId: PUB1, name: 'Owner', username: 'owner', role: 'ADMIN', email: 'owner@x.com', totpEnabled: true, tokensRevokedAt: null },
    { id: 2, publicId: PUB2, name: 'Cass', username: 'cass', role: 'Cashier', email: 'cass@x.com', totpEnabled: false, tokensRevokedAt: null },
  ];

  it('omits the erased tombstone row from the admin list', async () => {
    mockedPrisma.user.findMany.mockResolvedValue([...liveRows, erasedUser] as any);

    const res = await request(app).get('/api/users');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body.some((u: { name: string }) => u.name === 'Deleted User')).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('erased_');
  });

  it('keeps every user with a real email (login-capable rows are never hidden)', async () => {
    mockedPrisma.user.findMany.mockResolvedValue(liveRows as any);

    const res = await request(app).get('/api/users');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
  });
});

// ARTEX: Prisma operator injection at the login trust boundary — a JSON body
// like {"username":{"contains":"""}} must 400, never reach a where clause.
describe('POST /api/users/login — operator-injection guards', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'ADMIN';
  });

  it('rejects a non-string username (400, no Prisma lookup)', async () => {
    const res = await request(app)
      .post('/api/users/login')
      .send({ username: { contains: '' }, password: 'whatever' } as any);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:auth.missingCredentials');
    expect(mockedPrisma.user.findFirst).not.toHaveBeenCalled();
  });
});

// Manager-unlock tap-to-login: GET /staff-list is authenticated now (same
// tenant), and returns non-admin staff with minimal fields only. The 401
// paths (tokenless / cross-tenant) live in tenancy/loginModes.test.ts where
// authenticateToken is mocked header-aware.
describe('GET /api/users/staff-list — authenticated tap-to-login list', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'ADMIN';
  });

  it('returns non-admins only, keyed by publicId, without credential fields', async () => {
    mockedPrisma.user.findMany.mockResolvedValue([
      { publicId: PUB1, name: 'María', role: 'Cashier' },
      { publicId: PUB2, name: 'Admin', role: 'ADMIN' },
    ] as any);

    const res = await request(app).get('/api/users/staff-list');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: PUB1, name: 'María', role: 'Cashier' }]);
    expect(mockedPrisma.user.findMany).toHaveBeenCalledTimes(1);
  });
});

// Contract test (c): the wire :id is a publicId UUID now — a legacy numeric id
// must fail closed with 400, never reach Prisma or 404 like a real lookup.
describe('GET /api/users/:id — numeric legacy id rejected (400)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'ADMIN';
  });

  it('GET /api/users/123 (numeric) → 400 without a Prisma lookup', async () => {
    const res = await request(app).get('/api/users/123');
    expect(res.status).toBe(400);
    expect(mockedPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('GET by publicId → 200 with the publicId echoed', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue({
      id: 5, publicId: PUB1, name: 'María', username: 'maria', role: 'Cashier',
      email: null, totpEnabled: false, tokensRevokedAt: null,
    } as any);
    const res = await request(app).get(`/api/users/${PUB1}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(PUB1);
    expect(res.body).not.toHaveProperty('password');
  });
});

// Contract (expiry warnings): BOTH login tails resolve the tenant row, so the
// response carries tenantAccessUntil (ISO) — null when the tenant has no
// accessUntil. Banner data for the frontend; never on tenant-info (pre-auth).
describe('POST /api/users/login — tenantAccessUntil on login responses', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const ACCESS = new Date('2027-01-20T00:00:00Z');
  const tenantRow = (accessUntil: Date | null) => ({
    id: 1, publicId: PUB1, slug: 't1', name: 'Tenant One', status: 'ACTIVE', accessUntil,
  });
  const userRow = {
    id: 9, publicId: PUB2, username: 'owner', role: 'Admin',
    password: '$2a$12$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ012',
    tenantId: 1, totpEnabled: false, totpSecret: null,
  };

  it('owner email login carries tenantAccessUntil (ISO)', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue(userRow as any);
    mockedPrisma.tenant.findUnique.mockResolvedValue(tenantRow(ACCESS) as any);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(true);

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'owner@example.com', password: 'pw' });

    expect(res.status).toBe(200);
    expect(res.body.tenantAccessUntil).toBe('2027-01-20T00:00:00.000Z');
    compareSpy.mockRestore();
  });

  it('staff username login carries tenantAccessUntil (ISO)', async () => {
    mockedPrisma.settings.findUnique.mockResolvedValue(null as any);
    mockedPrisma.user.findFirst.mockResolvedValue(userRow as any);
    mockedPrisma.tenant.findUnique.mockResolvedValue(tenantRow(ACCESS) as any);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(true);

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'owner', password: 'pw' });

    expect(res.status).toBe(200);
    expect(res.body.tenantAccessUntil).toBe('2027-01-20T00:00:00.000Z');
    compareSpy.mockRestore();
  });

  it('tenant without accessUntil → tenantAccessUntil null', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue(userRow as any);
    mockedPrisma.tenant.findUnique.mockResolvedValue(tenantRow(null) as any);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(true);

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'owner@example.com', password: 'pw' });

    expect(res.status).toBe(200);
    expect(res.body.tenantAccessUntil).toBeNull();
    compareSpy.mockRestore();
  });
});
