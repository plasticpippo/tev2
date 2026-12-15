// Set before the app module is required: index.ts's import chain validates
// JWT_SECRET at module load, before its own dotenv.config() runs.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { db } from '../../db';
import { app } from '../../index';
import { SignJWT } from 'jose';
import { initI18n } from '../../i18n';
import { resetDeviceRegistryState } from '../../middleware/auth';
import * as logger from '../../utils/logger';

// CONTRACT-device-registry tests: X-Device-Id auto-registration, ban → 401
// deviceRevoked, throttle, route auth matrix. Real app + real auth middleware
// (the registry runs inside authenticateToken); both prisma clients mocked.
jest.mock('../../db', () => ({ db: mockDeep<PrismaClient>() }));
jest.mock('../../prisma', () => ({ prisma: mockDeep<PrismaClient>() }));

const mockedDb = db as unknown as DeepMockProxy<PrismaClient>;
const auditSpy = jest.spyOn(logger, 'logAuditEvent').mockImplementation(() => {});

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-for-development-only';

const GOOD_DEVICE = 'aaaaaaaa-1111-4aaa-8aaa-111111111111';
const BANNED_DEVICE = 'bbbbbbbb-2222-4bbb-8bbb-222222222222';
const OTHER_DEVICE = 'cccccccc-3333-4ccc-8ccc-333333333333';
const USER_ID = 42;

interface TestUser { id: string; username: string; role: string; }

async function generateTestToken(user: TestUser): Promise<string> {
  const secret = new TextEncoder().encode(JWT_SECRET);
  return new SignJWT({ id: user.id, username: user.username, role: user.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(secret);
}

const adminUser: TestUser = { id: '90000002-0000-4000-8000-000000000001', username: 'device-admin', role: 'ADMIN' };
const cashierUser: TestUser = { id: '90000002-0000-4000-8000-000000000002', username: 'device-cashier', role: 'CASHIER' };

let adminToken: string;
let cashierToken: string;

const authed = (token: string, deviceId?: string) => {
  const r = request(app).get('/api/devices').set('Authorization', `Bearer ${token}`);
  return deviceId ? r.set('X-Device-Id', deviceId) : r;
};

beforeAll(async () => {
  await initI18n();
  // isTokenRevoked: no blacklist hit; user row alive with Int id 42.
  mockedDb.revokedToken.findFirst.mockResolvedValue(null);
  mockedDb.user.findUnique.mockResolvedValue({ id: USER_ID, tokensRevokedAt: null } as any);
  adminToken = await generateTestToken(adminUser);
  cashierToken = await generateTestToken(cashierUser);
  // Default device lookup: unknown unless a test overrides it.
  mockedDb.device.findFirst.mockResolvedValue(null);
  mockedDb.device.findMany.mockResolvedValue([]);
  mockedDb.device.create.mockImplementation((async (args: any) => ({ id: 1, ...args.data })) as any);
});

afterAll(async () => {
  await mockedDb.$disconnect();
});

describe('Device registry middleware (X-Device-Id)', () => {
  beforeEach(() => {
    resetDeviceRegistryState();
    jest.clearAllMocks();
    mockedDb.revokedToken.findFirst.mockResolvedValue(null);
    mockedDb.user.findUnique.mockResolvedValue({ id: USER_ID, tokensRevokedAt: null } as any);
    mockedDb.device.findFirst.mockResolvedValue(null);
    mockedDb.device.findMany.mockResolvedValue([]);
    mockedDb.device.create.mockImplementation((async (args: any) => ({ id: 1, ...args.data })) as any);
    auditSpy.mockClear();
  });

  it('old-FE request without the header is unaffected (no device query, no 4xx)', async () => {
    const res = await authed(adminToken);
    expect(res.status).toBe(200);
    expect(mockedDb.device.findFirst).not.toHaveBeenCalled();
    expect(mockedDb.device.create).not.toHaveBeenCalled();
  });

  it('malformed (non-UUID-shape) header is ignored, never 4xx', async () => {
    const res = await authed(adminToken, 'not-a-uuid');
    expect(res.status).toBe(200);
    expect(mockedDb.device.findFirst).not.toHaveBeenCalled();
  });

  it('registers the device on the first authenticated request', async () => {
    const res = await authed(adminToken, GOOD_DEVICE);
    expect(res.status).toBe(200);
    expect(mockedDb.device.create).toHaveBeenCalledTimes(1);
    const data = mockedDb.device.create.mock.calls[0][0].data;
    expect(data.clientDeviceId).toBe(GOOD_DEVICE);
    expect(data.status).toBe('ACTIVE');
    expect(data.name).toBe(`Device ${GOOD_DEVICE.slice(0, 8)}`);
    expect(data.lastUserId).toBe(USER_ID);
    expect(data.lastSeenAt).toBeInstanceOf(Date);
  });

  it('BANNED device → 401 deviceRevoked on its next request', async () => {
    mockedDb.device.findFirst.mockImplementation(((args: any) =>
      Promise.resolve(
        args.where.clientDeviceId === BANNED_DEVICE
          ? { id: 2, status: 'BANNED' }
          : { id: 3, status: 'ACTIVE' }
      )) as any);
    const banned = await authed(adminToken, BANNED_DEVICE);
    expect(banned.status).toBe(401);
    expect(banned.body.error).toBeTruthy();
    expect(mockedDb.device.update).not.toHaveBeenCalled(); // no registration write for a banned device
    // Other devices are unaffected by the ban.
    const other = await authed(adminToken, OTHER_DEVICE);
    expect(other.status).toBe(200);
  });

  it('throttle: a second request within 60s does not write again', async () => {
    mockedDb.device.findFirst.mockResolvedValue({ id: 7, status: 'ACTIVE' } as any);
    mockedDb.device.update.mockResolvedValue({ id: 7 } as any);
    await authed(adminToken, GOOD_DEVICE);
    await authed(adminToken, GOOD_DEVICE);
    await authed(adminToken, GOOD_DEVICE);
    expect(mockedDb.device.update).toHaveBeenCalledTimes(1);
    expect(mockedDb.device.create).not.toHaveBeenCalled();
  });
});

describe('Device routes (GET/PATCH /api/devices)', () => {
  beforeEach(() => {
    resetDeviceRegistryState();
    jest.clearAllMocks();
    mockedDb.revokedToken.findFirst.mockResolvedValue(null);
    mockedDb.user.findUnique.mockResolvedValue({ id: USER_ID, tokensRevokedAt: null } as any);
    mockedDb.device.findFirst.mockResolvedValue(null);
    auditSpy.mockClear();
  });

  it('401 without a token', async () => {
    const res = await request(app).get('/api/devices');
    expect(res.status).toBe(401);
  });

  it('403 for a non-admin', async () => {
    const res = await authed(cashierToken);
    expect(res.status).toBe(403);
  });

  it('GET list exposes no raw Int ids on the wire', async () => {
    mockedDb.device.findMany.mockResolvedValue([{
      id: 5, tenantId: 1, lastUserId: USER_ID, tillId: 9,
      publicId: GOOD_DEVICE, name: 'Bar 1', status: 'ACTIVE',
      lastSeenAt: new Date('2026-12-12T10:00:00Z'), lastIp: '10.0.0.5',
      lastUser: { name: 'Luca' }, till: { name: 'Bar 1 till' },
    }] as any);
    const res = await authed(adminToken);
    expect(res.status).toBe(200);
    const d = res.body[0];
    expect(d.publicId).toBe(GOOD_DEVICE);
    expect(d.lastUserName).toBe('Luca');
    expect(d.tillName).toBe('Bar 1 till');
    for (const forbidden of ['id', 'tenantId', 'lastUserId', 'tillId', 'clientDeviceId']) {
      expect(d).not.toHaveProperty(forbidden);
    }
  });

  it('cross-tenant / unknown publicId → masked 404 (identical body)', async () => {
    const res = await request(app)
      .patch(`/api/devices/${OTHER_DEVICE}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'X' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'The requested resource was not found.', statusCode: 404 });
  });

  it('malformed publicId → same masked 404', async () => {
    const res = await request(app)
      .patch('/api/devices/garbage-id')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'X' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'The requested resource was not found.', statusCode: 404 });
  });

  it('rename: 200, DTO back, DEVICE_RENAMED audit', async () => {
    mockedDb.device.findFirst.mockResolvedValue({ id: 7, publicId: GOOD_DEVICE, name: 'Old', status: 'ACTIVE' } as any);
    mockedDb.device.update.mockResolvedValue({
      publicId: GOOD_DEVICE, name: 'Terrazza', status: 'ACTIVE',
      lastSeenAt: null, lastIp: null, lastUser: null, till: null,
    } as any);
    const res = await request(app)
      .patch(`/api/devices/${GOOD_DEVICE}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: '  Terrazza  ' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Terrazza');
    expect(mockedDb.device.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 }, data: { name: 'Terrazza' } }));
    expect(auditSpy).toHaveBeenCalledWith('DEVICE_RENAMED', expect.any(String), expect.objectContaining({ devicePublicId: GOOD_DEVICE, newName: 'Terrazza' }), expect.anything(), expect.anything());
  });

  it('ban: 200, DEVICE_BANNED audit; restore: DEVICE_RESTORED audit', async () => {
    mockedDb.device.findFirst.mockResolvedValue({ id: 7, publicId: GOOD_DEVICE, status: 'ACTIVE' } as any);
    mockedDb.device.update.mockResolvedValue({
      publicId: GOOD_DEVICE, name: 'Bar 1', status: 'BANNED',
      lastSeenAt: null, lastIp: null, lastUser: null, till: null,
    } as any);
    const res = await request(app)
      .patch(`/api/devices/${GOOD_DEVICE}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'BANNED' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('BANNED');
    expect(auditSpy).toHaveBeenCalledWith('DEVICE_BANNED', expect.any(String), expect.anything(), 'medium', expect.anything());

    mockedDb.device.findFirst.mockResolvedValue({ id: 7, publicId: GOOD_DEVICE, status: 'BANNED' } as any);
    mockedDb.device.update.mockResolvedValue({
      publicId: GOOD_DEVICE, name: 'Bar 1', status: 'ACTIVE',
      lastSeenAt: null, lastIp: null, lastUser: null, till: null,
    } as any);
    await request(app)
      .patch(`/api/devices/${GOOD_DEVICE}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'ACTIVE' });
    expect(auditSpy).toHaveBeenCalledWith('DEVICE_RESTORED', expect.any(String), expect.anything(), expect.anything(), expect.anything());
  });

  it('invalid status value → 400, invalid name → 400, empty body → 400', async () => {
    const mk = (body: object) =>
      request(app).patch(`/api/devices/${GOOD_DEVICE}`).set('Authorization', `Bearer ${adminToken}`).send(body);
    expect((await mk({ status: 'DESTROYED' })).status).toBe(400);
    expect((await mk({ name: '' })).status).toBe(400);
    expect((await mk({})).status).toBe(400);
  });
});

// The DB-level contract (SetNull on user delete, unique (tenantId, clientDeviceId))
// lives in the migration that creates the devices table — the hand-written one on
// the MySQL tree (backtick SQL) or the PG port delta on the Postgres tree
// (double-quoted SQL). Find it and match either quoting.
describe('Device migration SQL', () => {
  const migrationsDir = path.join(__dirname, '../../../prisma/migrations');
  const migrationFile = fs
    .readdirSync(migrationsDir)
    .map((dir) => path.join(migrationsDir, dir, 'migration.sql'))
    .filter((file) => fs.existsSync(file))
    .find((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return text.includes('CREATE TABLE `devices`') || text.includes('CREATE TABLE "devices"');
    });
  expect(migrationFile).toBeDefined();
  const sql = fs.readFileSync(migrationFile as string, 'utf8');

  it('last_user_id FK is ON DELETE SET NULL (user deletion nulls lastUserId)', () => {
    expect(sql).toMatch(/CONSTRAINT [`"]devices_last_user_id_fkey[`"] FOREIGN KEY \([`"]last_user_id[`"]\) REFERENCES [`"]users[`"]\([`"]id[`"]\) ON DELETE SET NULL/);
  });

  it('publicId unique; (tenantId, clientDeviceId) unique; tenantId indexed', () => {
    expect(sql).toMatch(/UNIQUE INDEX [`"]devices_public_id_key[`"](?: ON [`"]devices[`"])?\([`"]public_id[`"]\)/);
    expect(sql).toMatch(/UNIQUE INDEX [`"]devices_tenant_id_client_device_id_key[`"](?: ON [`"]devices[`"])?\([`"]tenant_id[`"], [`"]client_device_id[`"]\)/);
    expect(sql).toMatch(/INDEX [`"]devices_tenant_id_idx[`"](?: ON [`"]devices[`"])?\([`"]tenant_id[`"]\)/);
  });

  it('status defaults to ACTIVE', () => {
    expect(sql).toMatch(/[`"]status[`"] (?:VARCHAR\(191\)|TEXT) NOT NULL DEFAULT 'ACTIVE'/);
  });
});
