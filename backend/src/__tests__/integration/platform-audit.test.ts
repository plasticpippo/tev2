// Platform audit log suite: every action writes the right row, GET /api/platform/audit
// keeps the masked-404 auth behavior, limit clamps (never 400s), and failures
// (duplicate slug, wrong-password login) write NO row.
//
// - The masked-404 checks run before any DB access — always on.
// - The DB-backed checks are skipped unless BACKEND_DB_INTEGRATION=1 with a
//   reachable MySQL per DATABASE_URL (same gate as payment-receipt.test.ts),
//   so a plain `npx jest` stays green without a database.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

import request from 'supertest';
import { SignJWT } from 'jose';
import { initI18n } from '../../i18n';
import { prisma } from '../../prisma';
import { hashPassword } from '../../utils/password';
import { createTenant, updateTenant, resetTenantAdminPassword, recordAudit } from '../../services/platformService';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { app } = require('../../index');

const dbIntegrationEnabled = process.env.BACKEND_DB_INTEGRATION === '1';
const describeDb = dbIntegrationEnabled ? describe : describe.skip;
if (!dbIntegrationEnabled) {
  // eslint-disable-next-line no-console
  console.warn(
    '[platform-audit] Skipping DB-backed audit checks. ' +
      'Run with BACKEND_DB_INTEGRATION=1 and a reachable MySQL per DATABASE_URL to include them.'
  );
}

const ADMIN_HOST = 'admin.localhost';

// OPERATOR_LOGIN audit is fire-and-forget: the login response can beat the
// INSERT. Poll briefly before asserting so the check is deterministic.
const waitForAuditRow = async (where: Record<string, unknown>, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  let row = await prisma.platformAuditLog.findFirst({ where, orderBy: { id: 'desc' } });
  while (!row && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    row = await prisma.platformAuditLog.findFirst({ where, orderBy: { id: 'desc' } });
  }
  return row;
};
// Platform operator token: role PLATFORM_ADMIN and NO other claims (what
// platformAuth requires) — same pattern as platform-masking.test.ts.
const operatorToken = async (): Promise<string> => {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return new SignJWT({ role: 'PLATFORM_ADMIN' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secret);
};

const tenantToken = async (): Promise<string> => {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return new SignJWT({ id: 900200, username: 'audit-tenant-user', role: 'ADMIN' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secret);
};

describe('GET /api/platform/audit — masked-404 auth behavior (no DB needed)', () => {
  beforeAll(async () => {
    await initI18n();
  });

  it('404-masks without a token', async () => {
    const response = await request(app)
      .get('/api/platform/audit')
      .set('Host', ADMIN_HOST);
    expect(response.status).toBe(404);
    expect(response.body.statusCode).toBe(404);
    expect(response.body.correlationId).toBeDefined();
  });

  it('404-masks a tenant JWT', async () => {
    const response = await request(app)
      .get('/api/platform/audit')
      .set('Host', ADMIN_HOST)
      .set('Authorization', `Bearer ${await tenantToken()}`);
    expect(response.status).toBe(404);
    expect(response.body.statusCode).toBe(404);
    expect(response.body.correlationId).toBeDefined();
  });
});

describeDb('Platform audit log — DB-backed', () => {
  let opToken: string;

  beforeAll(async () => {
    await initI18n();
    // Fail fast when the DB is unreachable instead of letting the Prisma
    // engine retry forever (payment-receipt.test.ts pattern).
    let probeTimer: NodeJS.Timeout | undefined;
    const probeTimeout = new Promise<never>((_, reject) => {
      probeTimer = setTimeout(
        () => reject(new Error(`Database not reachable at DATABASE_URL=${process.env.DATABASE_URL ?? '(unset)'} within 8s.`)),
        8000
      );
    });
    const probe = prisma.$queryRaw`SELECT 1`;
    probe.catch(() => {});
    try {
      await Promise.race([probe, probeTimeout]);
    } finally {
      clearTimeout(probeTimer);
    }

    // createTenant copies Settings id=1 as defaults — seed a donor row when
    // the database doesn't have one (raw SQL: outside any tenant context).
    await prisma.$executeRawUnsafe(
      "INSERT INTO `Tenant` (`slug`, `name`, `timezone`, `status`, `createdAt`) " +
        "SELECT 'audit-seed', 'Audit Seed', 'Europe/Rome', 'ACTIVE', NOW(3) " +
        "WHERE NOT EXISTS (SELECT 1 FROM `Tenant` WHERE `id` = 1)"
    );
    await prisma.$executeRawUnsafe(
      "INSERT INTO `settings` (`taxMode`, `autoStartTime`, `tenantId`) " +
        "SELECT 'INCLUSIVE', '06:00', 1 WHERE NOT EXISTS (SELECT 1 FROM `settings` WHERE `id` = 1)"
    );

    // Login credentials for the OPERATOR_LOGIN (success) and failed-login cases.
        process.env.PLATFORM_ADMIN_EMAIL = 'platform-op@test.local';
    process.env.PLATFORM_ADMIN_PASSWORD_HASH = await hashPassword('operator-password-long-enough');
    opToken = await operatorToken();
  });

  afterAll(async () => {
    await prisma.$disconnect().catch(() => {});
  });

  it('each completed action writes the right audit row', async () => {
        const slug = `audit-a-${Date.now()}`;

    const tenant = await createTenant({
      name: 'Audit A',
      slug,
      adminUsername: 'audit-admin',
      adminPassword: 'long-enough-password-12',
    });
    let row = await prisma.platformAuditLog.findFirst({ where: { action: 'TENANT_CREATED', tenantId: tenant.id }, orderBy: { id: 'desc' } });
    expect(row).toMatchObject({ tenantName: 'Audit A', detail: `slug=${slug}; admin=audit-admin` });

    await updateTenant(tenant.publicId, { status: 'DISABLED' });
    row = await prisma.platformAuditLog.findFirst({ where: { action: 'TENANT_SUSPENDED', tenantId: tenant.id } });
    expect(row).toMatchObject({ tenantName: 'Audit A', detail: null });

    await updateTenant(tenant.publicId, { status: 'ACTIVE' });
    expect(await prisma.platformAuditLog.findFirst({ where: { action: 'TENANT_REENABLED', tenantId: tenant.id } })).toMatchObject({ detail: null });

    await updateTenant(tenant.publicId, { accessUntil: '2027-01-15T10:00:00.000Z' });
    expect(await prisma.platformAuditLog.findFirst({ where: { action: 'ACCESS_SET', tenantId: tenant.id } })).toMatchObject({ detail: '2027-01-15T10:00:00.000Z' });

    await updateTenant(tenant.publicId, { accessUntil: null });
    expect(await prisma.platformAuditLog.findFirst({ where: { action: 'ACCESS_REMOVED', tenantId: tenant.id } })).toMatchObject({ detail: null });

    // A PATCH carrying BOTH status and accessUntil writes TWO rows.
    const before = await prisma.platformAuditLog.count();
    await updateTenant(tenant.publicId, { status: 'DISABLED', accessUntil: '2027-02-01T00:00:00.000Z' });
    expect((await prisma.platformAuditLog.count()) - before).toBe(2);

    const admin = await prisma.user.findFirst({ where: { tenantId: tenant.id, role: 'Admin' } });
    await resetTenantAdminPassword(tenant.publicId, admin!.publicId, 'another-long-password');
    row = await prisma.platformAuditLog.findFirst({ where: { action: 'ADMIN_PASSWORD_RESET', tenantId: tenant.id } });
    expect(row).toMatchObject({ detail: 'username=audit-admin', tenantName: tenant.name });
    expect(row?.detail).not.toContain('another-long-password');

    // OPERATOR_LOGIN: success writes a row with the request ip as detail.
    const login = await request(app)
      .post('/api/platform/login')
      .set('Host', ADMIN_HOST)
      .set('Content-Type', 'application/json')
      .send({ email: 'platform-op@test.local', password: 'operator-password-long-enough' });
    expect(login.status).toBe(200);
    // Fire-and-forget insert may land just after the response — poll.
    row = await waitForAuditRow({ action: 'OPERATOR_LOGIN' });
    expect(row?.detail).toBeTruthy();
  });

  it('updateTenant PATCH to the current status writes NO new audit row', async () => {
    const slug = `audit-c-${Date.now()}`;
    const tenant = await createTenant({
      name: 'Audit C',
      slug,
      adminUsername: 'audit-admin-c',
      adminPassword: 'long-enough-password-12',
    });
    // Tenant is created ACTIVE — a PATCH setting ACTIVE again is a no-op.
    expect(tenant.status).toBe('ACTIVE');
    const before = await prisma.platformAuditLog.count();
    await updateTenant(tenant.publicId, { status: 'ACTIVE' });
    expect(await prisma.platformAuditLog.count()).toBe(before);
  });

  it('GET /audit returns 200 + newest-first entries with an operator token', async () => {
    const response = await request(app)
      .get('/api/platform/audit')
      .set('Host', ADMIN_HOST)
      .set('Authorization', `Bearer ${opToken}`);
    expect(response.status).toBe(200);
    const entries = response.body.entries;
    expect(Array.isArray(entries)).toBe(true);
    expect(entries.length).toBeGreaterThan(0);
    for (let i = 1; i < entries.length; i++) {
      const prev = new Date(entries[i - 1].createdAt).getTime();
      const curr = new Date(entries[i].createdAt).getTime();
      // createdAt desc, id desc tiebreak
      expect(prev > curr || (prev === curr && entries[i - 1].id > entries[i].id)).toBe(true);
    }
    expect(entries[0]).toHaveProperty('action');
    expect(entries[0]).toHaveProperty('createdAt');
  });

  it('limit clamps instead of erroring: 0→1, 1000→≤200, garbage→default', async () => {
        await recordAudit({ action: 'TENANT_SUSPENDED', tenantId: 999001, tenantName: 'Clamp T1' });
    await recordAudit({ action: 'TENANT_SUSPENDED', tenantId: 999002, tenantName: 'Clamp T2' });

    const get = (limit?: string) =>
      request(app)
        .get(`/api/platform/audit${limit ? `?limit=${limit}` : ''}`)
        .set('Host', ADMIN_HOST)
        .set('Authorization', `Bearer ${opToken}`);

    const one = await get('0');
    expect(one.status).toBe(200);
    expect(one.body.entries.length).toBe(1);

    const big = await get('1000');
    expect(big.status).toBe(200);
    expect(big.body.entries.length).toBeLessThanOrEqual(200);

    const garbage = await get('abc');
    const none = await get();
    expect(garbage.status).toBe(200);
    expect(garbage.body.entries.length).toBe(none.body.entries.length);
    // default/garbage clamp (50) must include more than the clamp of 0 did
    expect(garbage.body.entries.length).toBeGreaterThan(1);
  });

  it('duplicate-slug createTenant failure writes NO row', async () => {
        const slug = `audit-b-${Date.now()}`;
    const tenant = await createTenant({
      name: 'Audit B',
      slug,
      adminUsername: 'audit-admin-b',
      adminPassword: 'long-enough-password-12',
    });
    const before = await prisma.platformAuditLog.count();
    await expect(
      createTenant({ name: 'Audit B dup', slug, adminUsername: 'x', adminPassword: 'long-enough-password-12' })
    ).rejects.toMatchObject({ status: 409 });
    expect(await prisma.platformAuditLog.count()).toBe(before);
    void tenant;
  });

  it('failed platform login (wrong password) writes NO row', async () => {
    const before = await prisma.platformAuditLog.count();
    const response = await request(app)
      .post('/api/platform/login')
      .set('Host', ADMIN_HOST)
      .set('Content-Type', 'application/json')
      .send({ email: 'platform-op@test.local', password: 'definitely-not-the-password' });
    expect(response.status).toBe(401);
    expect(await prisma.platformAuditLog.count()).toBe(before);
  });
});
