// Set before the app module is required: index.ts's import chain validates
// JWT_SECRET at module load, before its own dotenv.config() runs.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

import request from 'supertest';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { db } from '../../db';
import { app } from '../../index';
import { SignJWT } from 'jose';
import { initI18n } from '../../i18n';

// ROLE-guard suite: every assertion fires in middleware before a handler
// touches the data layer, so no database is needed. The fail-closed blacklist
// check (isTokenRevoked) and the handlers are DB-backed — both prisma clients
// are mocked; the blacklist stub reports every fixture token as live.
jest.mock('../../db', () => ({ db: mockDeep<PrismaClient>() }));
jest.mock('../../prisma', () => ({ prisma: mockDeep<PrismaClient>() }));

const mockedDb = db as unknown as DeepMockProxy<PrismaClient>;

// Test utilities
const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-for-development-only';

interface TestUser {
  id: string; // PUBLIC id (UUID) — session JWTs carry publicIds now
  username: string;
  role: string;
}

async function generateTestToken(user: TestUser): Promise<string> {
  const secret = new TextEncoder().encode(JWT_SECRET);
  return new SignJWT({
    id: user.id,
    username: user.username,
    role: user.role,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(secret);
}

// Fixtures — ids far outside real data ranges so 403s fire in middleware
// before any handler/DB access, keeping these tests side-effect-free.
const adminUser: TestUser = { id: '90000001-0000-4000-8000-000000000001', username: 'guard-admin', role: 'ADMIN' };
const cashierUser: TestUser = { id: '90000001-0000-4000-8000-000000000002', username: 'guard-cashier', role: 'CASHIER' };
const waiterUser: TestUser = { id: '90000001-0000-4000-8000-000000000003', username: 'guard-waiter', role: 'WAITER' };
const dummyId = 999999;

describe('Integration Tests: Admin guards on rooms/tables/customers writes', () => {
  let adminToken: string;
  let cashierToken: string;
  let waiterToken: string;

  beforeAll(async () => {
    await initI18n();
    // isTokenRevoked: no blacklist hit, user row alive → tokens accepted.
    // Lookup is by publicId now and returns the resolved user (Int id inside).
    mockedDb.revokedToken.findFirst.mockResolvedValue(null);
    mockedDb.user.findUnique.mockResolvedValue({ tokensRevokedAt: null } as any);
    adminToken = await generateTestToken(adminUser);
    cashierToken = await generateTestToken(cashierUser);
    waiterToken = await generateTestToken(waiterUser);
  });

  afterAll(async () => {
    await mockedDb.$disconnect();
  });

  const expectCashierForbidden = async (
    method: 'post' | 'put' | 'delete' | 'patch',
    url: string,
    body?: Record<string, unknown>
  ) => {
    const cashierResponse = await request(app)[method](url)
      .set('Authorization', `Bearer ${cashierToken}`)
      .set('Content-Type', 'application/json')
      .send(body ?? {});

    // Control: the same request with an admin token must NOT be role-rejected
    // (it may 400/404 because of the dummy id, but never 403), proving the
    // cashier 403 comes from requireAdmin and not CSRF or something else.
    const adminResponse = await request(app)[method](url)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'application/json')
      .send(body ?? {});

    expect(cashierResponse.status).toBe(403);
    expect(adminResponse.status).not.toBe(403);
  };

  describe('Rooms writes require admin', () => {
    it('POST /api/rooms rejects cashier', async () => {
      await expectCashierForbidden('post', '/api/rooms', { name: 'Should Not Exist' });
    });

    it('PUT /api/rooms/:id rejects cashier', async () => {
      await expectCashierForbidden('put', `/api/rooms/${dummyId}`, { name: 'Nope' });
    });

    it('DELETE /api/rooms/:id rejects cashier', async () => {
      await expectCashierForbidden('delete', `/api/rooms/${dummyId}`);
    });
  });

  describe('Tables writes require admin', () => {
    it('POST /api/tables rejects cashier', async () => {
      await expectCashierForbidden('post', '/api/tables', { name: 'T-99', roomId: dummyId });
    });

    it('PUT /api/tables/:id rejects cashier', async () => {
      await expectCashierForbidden('put', `/api/tables/${dummyId}`, { name: 'Nope' });
    });

    it('DELETE /api/tables/:id rejects cashier', async () => {
      await expectCashierForbidden('delete', `/api/tables/${dummyId}`);
    });

    it('PUT /api/tables/:id/position rejects cashier', async () => {
      await expectCashierForbidden('put', `/api/tables/${dummyId}/position`, { x: 0, y: 0 });
    });
  });

  describe('Customer deletes require admin, cashier writes stay allowed', () => {
    it('DELETE /api/customers/:id rejects cashier', async () => {
      await expectCashierForbidden('delete', `/api/customers/${dummyId}`);
    });

    it('POST /api/customers is not role-rejected for cashier (checkout flow)', async () => {
      const response = await request(app)
        .post('/api/customers')
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json')
        .send({});

      // May be 400 (validation) but must never be a 403 role rejection
      expect(response.status).not.toBe(403);
    });

    it('PATCH /api/customers/:id/toggle-status is not role-rejected for cashier', async () => {
      const response = await request(app)
        .patch(`/api/customers/${dummyId}/toggle-status`)
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json')
        .send({});

      // May be 404 (dummy id) but must never be a 403 role rejection
      expect(response.status).not.toBe(403);
    });
  });

  describe('Invoice document endpoints require Admin or Cashier', () => {
    const expectWaiterForbidden = async (
      url: string,
      body?: Record<string, unknown>
    ) => {
      const waiterResponse = await request(app)
        .post(url)
        .set('Authorization', `Bearer ${waiterToken}`)
        .set('Content-Type', 'application/json')
        .send(body ?? {});

      expect(waiterResponse.status).toBe(403);

      // Controls: admin and cashier pass the role guard (they may fail with
      // 400/404 because of the dummy id, but never 403)
      const adminResponse = await request(app)
        .post(url)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send(body ?? {});
      expect(adminResponse.status).not.toBe(403);

      const cashierResponse = await request(app)
        .post(url)
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json')
        .send(body ?? {});
      expect(cashierResponse.status).not.toBe(403);
    };

    it('POST /api/invoices rejects unprivileged roles', async () => {
      await expectWaiterForbidden('/api/invoices', { transactionId: dummyId });
    });

    it('POST /api/invoices/:id/issue rejects unprivileged roles', async () => {
      await expectWaiterForbidden(`/api/invoices/${dummyId}/issue`, {});
    });

    it('POST /api/invoices/:id/regenerate-pdf rejects unprivileged roles', async () => {
      await expectWaiterForbidden(`/api/invoices/${dummyId}/regenerate-pdf`, {});
    });
  });

  // Platform console (/api/platform) — mounted on the app router; its guard
  // (platformAuth) runs BEFORE any DB access, so these are DB-free.
  // Auth failures are masked as app-wide 404 not-founds (pentest F-06) so a
  // registered route can't be distinguished from an unregistered one.
  describe('Platform API guards', () => {
    it('GET /api/platform/tenants without token → 404 (masked, not-found shape)', async () => {
      const response = await request(app).get('/api/platform/tenants');
      expect(response.status).toBe(404);
      expect(response.body.statusCode).toBe(404);
      expect(response.body.correlationId).toBeDefined();
    });

    it('GET /api/platform/tenants with a tenant (user) JWT → 404 (masked, not-found shape)', async () => {
      const response = await request(app)
        .get('/api/platform/tenants')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(response.status).toBe(404);
      expect(response.body.statusCode).toBe(404);
    });

    it('POST /api/platform/login with wrong credentials → 401 (login stays findable by design)', async () => {
      const response = await request(app)
        .post('/api/platform/login')
        .set('Content-Type', 'application/json')
        .send({ email: 'nobody@example.com', password: 'definitely-not-the-password' });
      expect(response.status).toBe(401);
    });
  });
});
