/**
 * Contract test (e): platform PATCH /tenants/:id and reset-password take
 * PUBLIC ids (UUID strings) now — numeric/legacy ids fail closed with 400
 * before the service layer is touched.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { SignJWT } from 'jose';

const updateTenant = jest.fn();
const resetTenantAdminPassword = jest.fn();

jest.mock('../../services/platformService', () => ({
  listTenants: jest.fn().mockResolvedValue([]),
  createTenant: jest.fn(),
  updateTenant: (...args: unknown[]) => updateTenant(...args),
  resetTenantAdminPassword: (...args: unknown[]) => resetTenantAdminPassword(...args),
  recordAudit: jest.fn().mockResolvedValue(undefined),
  listAudit: jest.fn().mockResolvedValue([]),
}));

jest.mock('../../utils/jwtSecretValidation', () => ({ validateJwtSecret: jest.fn() }));

import { platformRouter } from '../../handlers/platform';

const TENANT_PUB = '77777777-7777-4777-8777-777777777777';
const ADMIN_PUB = '88888888-8888-4888-8888-888888888888';

const app = express();
app.use(express.json());
app.use('/api/platform', platformRouter);

let platformToken: string;

describe('platform routes — publicId :id / :userId (contract test e)', () => {
  beforeAll(async () => {
    platformToken = await new SignJWT({ role: 'PLATFORM_ADMIN' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    updateTenant.mockResolvedValue({ id: 7, publicId: TENANT_PUB, status: 'DISABLED' });
    resetTenantAdminPassword.mockResolvedValue(undefined);
  });

  test('PATCH /tenants/:id by publicId works and passes the publicId down', async () => {
    const res = await request(app)
      .patch(`/api/platform/tenants/${TENANT_PUB}`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ status: 'DISABLED' });

    expect(res.status).toBe(200);
    expect(updateTenant).toHaveBeenCalledWith(TENANT_PUB, { status: 'DISABLED' });
  });

  test('PATCH /tenants/:id with a NUMERIC id → 400, service untouched', async () => {
    const res = await request(app)
      .patch('/api/platform/tenants/7')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ status: 'DISABLED' });

    expect(res.status).toBe(400);
    expect(updateTenant).not.toHaveBeenCalled();
  });

  test('reset-password by publicIds works and passes both publicIds down', async () => {
    const res = await request(app)
      .post(`/api/platform/tenants/${TENANT_PUB}/admins/${ADMIN_PUB}/reset-password`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ newPassword: 'a-long-enough-password' });

    expect(res.status).toBe(204);
    expect(resetTenantAdminPassword).toHaveBeenCalledWith(TENANT_PUB, ADMIN_PUB, 'a-long-enough-password');
  });

  test('reset-password with NUMERIC ids → 400, service untouched', async () => {
    const res = await request(app)
      .post('/api/platform/tenants/7/admins/3/reset-password')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ newPassword: 'a-long-enough-password' });

    expect(res.status).toBe(400);
    expect(resetTenantAdminPassword).not.toHaveBeenCalled();
  });
});
