/**
 * Platform archive lifecycle: POST /tenants/:id/export, POST /tenants/:id/archive
 * (export-first, 502 on export failure), PATCH refusing ARCHIVED (409), and
 * the erasure-log route. Router-level wiring; service behavior is covered in
 * platformArchive.test.ts / erasureService.test.ts.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

import request from 'supertest';
import express from 'express';
import { SignJWT } from 'jose';

const archiveTenant = jest.fn();
const updateTenant = jest.fn();
const listErasureLog = jest.fn();

jest.mock('../../services/platformService', () => ({
  listTenants: jest.fn().mockResolvedValue([]),
  createTenant: jest.fn(),
  updateTenant: (...args: unknown[]) => updateTenant(...args),
  resetTenantAdminPassword: jest.fn(),
  archiveTenant: (...args: unknown[]) => archiveTenant(...args),
  listErasureLog: (...args: unknown[]) => listErasureLog(...args),
  recordAudit: jest.fn().mockResolvedValue(undefined),
  listAudit: jest.fn().mockResolvedValue([]),
}));

jest.mock('../../utils/jwtSecretValidation', () => ({ validateJwtSecret: jest.fn() }));

import { platformRouter } from '../../handlers/platform';

const TENANT_PUB = '77777777-7777-4777-8777-777777777777';

const app = express();
app.use(express.json());
app.use('/api/platform', platformRouter);

let platformToken: string;

beforeAll(async () => {
  platformToken = await new SignJWT({ role: 'PLATFORM_ADMIN' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
});

beforeEach(() => {
  jest.clearAllMocks();
  archiveTenant.mockResolvedValue({
    tenant: { id: 7, publicId: TENANT_PUB, status: 'ARCHIVED' },
    export: { data: { product: [] }, skipped: [], filename: 'assopos-x.json' },
  });
  listErasureLog.mockResolvedValue([]);
});

describe('POST /api/platform/tenants/:id/export', () => {
  it('requires platformAuth (tokenless → app-wide 404 shape)', async () => {
    const res = await request(app).post(`/api/platform/tenants/${TENANT_PUB}/export`);
    expect(res.status).toBe(404);
  });

  it('numeric id → 400, nothing called', async () => {
    const res = await request(app)
      .post('/api/platform/tenants/7/export')
      .set('Authorization', `Bearer ${platformToken}`);
    expect(res.status).toBe(400);
    expect(archiveTenant).not.toHaveBeenCalled();
  });
});

describe('POST /api/platform/tenants/:id/archive', () => {
  it('archives and returns tenant + export document', async () => {
    const res = await request(app)
      .post(`/api/platform/tenants/${TENANT_PUB}/archive`)
      .set('Authorization', `Bearer ${platformToken}`);

    expect(res.status).toBe(200);
    expect(res.body.tenant.status).toBe('ARCHIVED');
    expect(res.body.export).toEqual({ product: [] });
    expect(res.body.filename).toBe('assopos-x.json');
  });

  it('export failure (502 from the service) leaves the tenant unchanged', async () => {
    archiveTenant.mockRejectedValue(Object.assign(new Error('Tenant export failed — tenant not archived'), { status: 502 }));
    const res = await request(app)
      .post(`/api/platform/tenants/${TENANT_PUB}/archive`)
      .set('Authorization', `Bearer ${platformToken}`);
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/export failed/i);
  });
});

describe('PATCH /api/platform/tenants/:id — archive guard', () => {
  it('PATCH status ARCHIVED → 409, service never called (archive route only)', async () => {
    const res = await request(app)
      .patch(`/api/platform/tenants/${TENANT_PUB}`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ status: 'ARCHIVED' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/archive/i);
    expect(updateTenant).not.toHaveBeenCalled();
  });

  it('PATCH ARCHIVED→ACTIVE (reactivation) is allowed and passes through', async () => {
    updateTenant.mockResolvedValue({ id: 7, status: 'ACTIVE' });
    const res = await request(app)
      .patch(`/api/platform/tenants/${TENANT_PUB}`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ status: 'ACTIVE' });
    expect(res.status).toBe(200);
    expect(updateTenant).toHaveBeenCalledWith(TENANT_PUB, { status: 'ACTIVE' });
  });
});

describe('GET /api/platform/erasure-log', () => {
  it('returns pseudonymous tombstones (limit clamped)', async () => {
    listErasureLog.mockResolvedValue([{ id: 1, scope: 'USER', tenantId: 7, pseudonymousRef: 'u-pub' }]);
    const res = await request(app)
      .get('/api/platform/erasure-log?limit=999')
      .set('Authorization', `Bearer ${platformToken}`);
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(1);
    expect(listErasureLog).toHaveBeenCalledWith(200);
  });

  it('tokenless → masked 404 (platformAuth only)', async () => {
    const res = await request(app).get('/api/platform/erasure-log');
    expect(res.status).toBe(404);
    expect(listErasureLog).not.toHaveBeenCalled();
  });
});
