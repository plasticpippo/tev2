import request from 'supertest';
import { SignJWT } from 'jose';
import { initI18n } from '../../i18n';

// Pentest F-06/F-04/F-10 hardening checks: platform auth failures must be
// shape-identical to the app-wide 404, and /version must be gated to the
// admin host. These hit the real app (no db mocks needed — the guarded paths
// run before any DB access).

// Set before the app module is required: index.ts's import chain validates
// JWT_SECRET at module load, before its own dotenv.config() runs.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { app } = require('../../index');

describe('Platform route masking + /version host gate', () => {
  beforeAll(async () => {
    await initI18n();
  });

  it('(a) GET /api/version from a non-admin host → 404', async () => {
    const response = await request(app)
      .get('/api/version')
      .set('Host', 'tenant-a.localhost');
    expect(response.status).toBe(404);
    expect(response.body.error).toBe('The requested resource was not found.');
  });

  it('GET /api/version from the admin host → 200 with version info', async () => {
    const response = await request(app)
      .get('/api/version')
      .set('Host', 'admin.localhost');
    expect(response.status).toBe(200);
    expect(response.body.name).toBe('assopos-backend');
  });

  it('(b) platformAuth failure shape matches the app-wide not-found shape', async () => {
    const guarded = await request(app).get('/api/platform/tenants');
    const unregistered = await request(app).get('/api/definitely-not-a-route-xyz');

    expect(guarded.status).toBe(404);
    expect(unregistered.status).toBe(404);
    // Same key sets (correlationId values differ by design)
    expect(Object.keys(guarded.body).sort()).toEqual(Object.keys(unregistered.body).sort());
    expect(guarded.body.statusCode).toBe(404);
    // Same message template (in non-prod it embeds the requested path, exactly
    // like any unregistered route — in prod both are the generic message)
    expect(guarded.body.error).toContain('not found');
    expect(unregistered.body.error).toContain('not found');
    expect(guarded.body.correlationId).toBeDefined();
  });

  it('platformAuth rejects a tenant (user) JWT with the not-found shape too', async () => {
    const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
    const tenantToken = await new SignJWT({
      id: 900100,
      username: 'mask-user',
      role: 'ADMIN',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);

    const response = await request(app)
      .get('/api/platform/tenants')
      .set('Authorization', `Bearer ${tenantToken}`);
    expect(response.status).toBe(404);
    expect(response.body.statusCode).toBe(404);
    expect(response.body.correlationId).toBeDefined();
  });

  it('POST /api/platform/login with wrong credentials stays 401 (findable by design)', async () => {
    const response = await request(app)
      .post('/api/platform/login')
      .set('Content-Type', 'application/json')
      .send({ email: 'nobody@example.com', password: 'not-the-password' });
    expect(response.status).toBe(401);
  });
});
