import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { createHash } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { usersRouter } from '../../handlers/users';
import { prisma } from '../../prisma';
import { comparePassword } from '../../utils/password';
import * as emailService from '../../services/emailService';

// Raw prisma client (Settings lookups for the password policy, platform audit).
jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

// db: the REAL tenant-scoped proxy over plain fake delegates. buildTenantScopedPrisma
// passes jest mockDeep doubles through unscoped, so we hand it a prisma-shaped
// object with no $extends — the scoping then actually applies in cloud mode.
jest.mock('../../db', () => {
  const { buildTenantScopedPrisma } = jest.requireActual('../../tenancy/prismaTenantExtension');
  const base = {
    user: { findFirst: jest.fn(), update: jest.fn() },
    passwordResetToken: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  };
  (globalThis as any).__pwResetBase = base;
  return { db: buildTenantScopedPrisma(base as any) };
});

jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
}));

jest.mock('../../services/emailService', () => ({
  sendEmail: jest.fn().mockResolvedValue({ success: true }),
}));

// Partial mock: isTenantBlocked stays real, only the slug lookup is stubbed.
jest.mock('../../services/tenantService', () => {
  const actual = jest.requireActual('../../services/tenantService');
  return {
    getTenantBySlug: jest.fn(),
    isTenantBlocked: actual.isTenantBlocked,
  };
});

import { db } from '../../db';

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;
const sendEmailMock = emailService.sendEmail as jest.Mock;
// Underlying (unwrapped) jest.fn delegates of the scoped proxy above.
const base = (globalThis as any).__pwResetBase;
const fakeUser = base.user as Record<string, jest.Mock>;
const fakeToken = base.passwordResetToken as Record<string, jest.Mock>;

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

// ---------------------------------------------------------------------------
// Harness: pre-auth routes, no authenticateToken. req.t echoes keys like the
// users.test.ts harness does. trust proxy so X-Forwarded-For gives each test
// its own rate-limit bucket.
// ---------------------------------------------------------------------------
const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/users', usersRouter);

// ---------------------------------------------------------------------------
// In-memory user/token rows. The scoped proxy ANDs { tenantId } into every
// where clause in cloud mode — the matchers below honor both shapes.
// ---------------------------------------------------------------------------
interface FakeUser { id: number; username: string; email: string | null; tenantId: number }
interface FakeToken { id: number; tenantId: number; userId: number; tokenHash: string; expiresAt: Date; usedAt: Date | null }

const users: FakeUser[] = [];
const tokens: FakeToken[] = [];

const scopeOf = (where: any) => ({
  or: where?.OR,
  tenantId: where?.tenantId ?? where?.AND?.find((c: any) => c && typeof c === 'object' && c.tenantId !== undefined)?.tenantId,
});

const matchUser = (u: FakeUser, or: any[], tenantId?: number) =>
  (tenantId === undefined || u.tenantId === tenantId) &&
  or.some((c: any) => (c.username !== undefined ? u.username === c.username : u.email === c.email));

const installMocks = () => {
  fakeUser.findFirst.mockImplementation(({ where }: any) => {
    const { or, tenantId } = scopeOf(where);
    return Promise.resolve(users.find((u) => matchUser(u, or ?? [], tenantId)) ?? null);
  });
  fakeToken.findFirst.mockImplementation(({ where }: any) => {
    const { tenantId } = scopeOf(where);
    return Promise.resolve(
      tokens.find((t) =>
        (tenantId === undefined || t.tenantId === tenantId) &&
        t.userId === where?.userId &&
        t.tokenHash === where?.tokenHash &&
        (where?.usedAt === null ? t.usedAt === null : true) &&
        (!where?.expiresAt?.gt || t.expiresAt > where.expiresAt.gt)
      ) ?? null
    );
  });
  fakeToken.updateMany.mockImplementation(({ where, data }: any) => {
    let count = 0;
    tokens.forEach((t) => {
      if (t.userId === where.userId && t.usedAt === null) {
        t.usedAt = data.usedAt;
        count += 1;
      }
    });
    return Promise.resolve({ count });
  });
  fakeToken.create.mockImplementation(({ data }: any) => {
    const row: FakeToken = { id: tokens.length + 1, usedAt: null, ...data };
    tokens.push(row);
    return Promise.resolve(row);
  });
  fakeToken.update.mockImplementation(({ where, data }: any) => {
    const row = tokens.find((t) => t.id === where.id)!;
    Object.assign(row, data);
    return Promise.resolve(row);
  });
};

const tokenFromEmail = (callIndex: number): string => {
  const html = sendEmailMock.mock.calls[callIndex][0].html as string;
  const m = html.match(/#reset=([0-9a-f]{64})/);
  if (!m) throw new Error('no reset token found in email html');
  return m[1];
};

beforeEach(() => {
  jest.clearAllMocks();
  users.length = 0;
  tokens.length = 0;
  users.push(
    { id: 7, username: 'alice', email: 'alice@example.com', tenantId: 1 },
    { id: 8, username: 'bob', email: null, tenantId: 1 },
    { id: 9, username: 'carol', email: 'carol@example.com', tenantId: 2 },
  );
  installMocks();
  mockedPrisma.settings.findUnique.mockResolvedValue(null); // default policy: min 12
  mockedPrisma.platformAuditLog.create.mockResolvedValue({} as any);
});

describe('POST /api/users/password/forgot', () => {
  it('unknown username → 200 identical generic body, no token, no email', async () => {
    const res = await request(app).post('/api/users/password/forgot')
      .set('X-Forwarded-For', '10.0.0.1')
      .send({ username: 'ghost' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(fakeToken.create).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('real user → token row stores sha256 (not plaintext), email sent with the token link', async () => {
    const res = await request(app).post('/api/users/password/forgot')
      .set('X-Forwarded-For', '10.0.0.2')
      .send({ username: 'alice' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    expect(fakeToken.create).toHaveBeenCalledTimes(1);
    const created = fakeToken.create.mock.calls[0][0].data;
    expect(created.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    const mail = sendEmailMock.mock.calls[0][0];
    expect(mail.to).toBe('alice@example.com');
    const plain = tokenFromEmail(0);
    expect(created.tokenHash).toBe(sha256(plain)); // sha256 of the emailed token…
    expect(created.tokenHash).not.toBe(plain);      // …never the plaintext itself

    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'PASSWORD_RESET_REQUESTED' }) })
    );
  });

  it('non-string username → 400 (operator-injection guard)', async () => {
    const res = await request(app).post('/api/users/password/forgot')
      .set('X-Forwarded-For', '10.0.0.3')
      .send({ username: { $ne: null } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:auth.missingCredentials');
    expect(fakeUser.findFirst).not.toHaveBeenCalled();
  });

  it('email-less user → 200 generic, NO email queued, NO token row', async () => {
    const res = await request(app).post('/api/users/password/forgot')
      .set('X-Forwarded-For', '10.0.0.4')
      .send({ username: 'bob' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(fakeToken.create).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('6th request in the window → 429', async () => {
    const send = () => request(app).post('/api/users/password/forgot')
      .set('X-Forwarded-For', '10.0.0.5')
      .send({ username: 'flood-user' });
    for (let i = 0; i < 5; i += 1) {
      expect((await send()).status).toBe(200);
    }
    expect((await send()).status).toBe(429);
  });

  it('stale-token invalidation: two forgot requests → only the latest token works', async () => {
    await request(app).post('/api/users/password/forgot').set('X-Forwarded-For', '10.0.0.6').send({ username: 'alice' });
    await request(app).post('/api/users/password/forgot').set('X-Forwarded-For', '10.0.0.7').send({ username: 'alice' });

    // The second issue spent the first token: updateMany hit the unused row.
    expect(fakeToken.updateMany).toHaveBeenCalledTimes(2);
    const spent = fakeToken.updateMany.mock.calls[1][0];
    expect(spent.where).toMatchObject({ userId: 7, usedAt: null });
    expect(spent.data.usedAt).toBeInstanceOf(Date);
    expect(tokens.filter((t) => t.usedAt !== null)).toHaveLength(1);

    const first = tokenFromEmail(0);
    const second = tokenFromEmail(1);
    expect(first).not.toBe(second);

    const oldRes = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.0.8')
      .send({ username: 'alice', token: first, newPassword: 'NewPassword123!' });
    expect(oldRes.status).toBe(401);

    const newRes = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.0.9')
      .send({ username: 'alice', token: second, newPassword: 'NewPassword123!' });
    expect(newRes.status).toBe(200);
  });
});

describe('POST /api/users/password/reset', () => {
  const seedToken = async (over: Partial<FakeToken> = {}) => {
    tokens.push({
      id: 1, tenantId: 1, userId: 7,
      tokenHash: sha256('goodtoken'),
      expiresAt: new Date(Date.now() + 45 * 60 * 1000),
      usedAt: null,
      ...over,
    });
  };

  it('happy path: password updated (real bcrypt), tokensRevokedAt bumped, token usedAt set', async () => {
    await seedToken();
    const res = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.1.1')
      .send({ username: 'alice', token: 'goodtoken', newPassword: 'NewPassword123!' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    expect(fakeToken.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { usedAt: expect.any(Date) },
    });
    const update = fakeUserUpdate();
    expect(update.where).toEqual({ id: 7 });
    expect(update.data.tokensRevokedAt).toBeInstanceOf(Date);
    // Real bcrypt check against the stored (hashed) value.
    expect(await comparePassword('NewPassword123!', update.data.password as string)).toBe(true);
    expect(update.data.password).not.toBe('NewPassword123!');

    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'PASSWORD_RESET_COMPLETED' }) })
    );
  });

  it('expired token → 401', async () => {
    await seedToken({ expiresAt: new Date(Date.now() - 1000) });
    const res = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.1.2')
      .send({ username: 'alice', token: 'goodtoken', newPassword: 'NewPassword123!' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('errors:auth.invalidResetToken');
    expect(mockedPrisma.user.update).not.toHaveBeenCalled();
  });

  it('reused (already spent) token → 401', async () => {
    await seedToken({ usedAt: new Date(Date.now() - 1000) });
    const res = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.1.3')
      .send({ username: 'alice', token: 'goodtoken', newPassword: 'NewPassword123!' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('errors:auth.invalidResetToken');
  });

  it('wrong token → 401', async () => {
    await seedToken();
    const res = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.1.4')
      .send({ username: 'alice', token: 'wrongtoken', newPassword: 'NewPassword123!' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('errors:auth.invalidResetToken');
  });

  it('weak password → 400 (tenant policy, same as password change)', async () => {
    await seedToken();
    const res = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.1.5')
      .send({ username: 'alice', token: 'goodtoken', newPassword: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/12/);
    expect(mockedPrisma.user.update).not.toHaveBeenCalled();
  });

  it('non-string body → 400', async () => {
    const res = await request(app).post('/api/users/password/reset')
      .set('X-Forwarded-For', '10.0.1.6')
      .send({ username: { $ne: null }, token: 123, newPassword: 'NewPassword123!' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:auth.missingCredentials');
    expect(fakeUser.findFirst).not.toHaveBeenCalled();
  });
});

// The reset handler updates the user via the (scoped) db client.
const fakeUserUpdate = () => fakeUser.update.mock.calls[0][0];

// ---------------------------------------------------------------------------
// Cloud-mode scoping: routes behind the real tenantMiddleware. Must run LAST
// (it flips CLOUD_MODE on for the process).
// ---------------------------------------------------------------------------
describe('password reset — cloud-mode tenant scoping', () => {
  let cloudApp: express.Express;
  const alpha = { id: 1, publicId: '11111111-1111-4111-8111-111111111111', slug: 'alpha', name: 'Alpha', status: 'ACTIVE', accessUntil: null };

  beforeAll(async () => {
    process.env.CLOUD_MODE = '1';
    const { tenantMiddleware } = await import('../../middleware/tenant');
    const { getTenantBySlug } = await import('../../services/tenantService');
    (getTenantBySlug as jest.Mock).mockImplementation(async (slug: string) =>
      slug === 'alpha' ? alpha : slug === 'beta' ? { ...alpha, id: 2, slug: 'beta', name: 'Beta' } : null
    );
    cloudApp = express();
    cloudApp.set('trust proxy', true);
    cloudApp.use(express.json());
    cloudApp.use((req: Request, _res: Response, next: NextFunction) => {
      (req as any).t = (key: string) => key;
      (req as any).correlationId = 'test';
      next();
    });
    cloudApp.use(tenantMiddleware);
    cloudApp.use('/api/users', usersRouter);
  });

  afterAll(() => {
    delete process.env.CLOUD_MODE;
  });

  it('token of tenant B against slug A → 401 (fail-closed by scoping)', async () => {
    // carol's token lives in tenant 2 (issued via slug beta)…
    const res = await request(cloudApp).post('/api/users/password/forgot')
      .set('x-tenant-slug', 'beta').send({ username: 'carol' });
    expect(res.status).toBe(200);
    const token = tokenFromEmail(0);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].tenantId).toBe(2);

    // …but the reset request carries slug alpha: the scoped lookup must not see it.
    const reset = await request(cloudApp).post('/api/users/password/reset')
      .set('x-tenant-slug', 'alpha').send({ username: 'carol', token, newPassword: 'NewPassword123!' });
    expect(reset.status).toBe(401);
    expect(reset.body.error).toBe('errors:auth.invalidResetToken');
  });

  it('disabled tenant → masked 404 (tenant middleware blocks before the handler)', async () => {
    const { clearTenantCache } = await import('../../middleware/tenant');
    const { getTenantBySlug } = await import('../../services/tenantService');
    clearTenantCache();
    (getTenantBySlug as jest.Mock).mockImplementation(async () => ({ ...alpha, status: 'DISABLED' }));
    const blocked = await request(cloudApp).post('/api/users/password/forgot')
      .set('x-tenant-slug', 'alpha').send({ username: 'alice' });
    expect(blocked.status).toBe(404);
    expect(blocked.body).toEqual({ error: 'Unknown tenant' });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(fakeToken.create).not.toHaveBeenCalled();
  });
});
