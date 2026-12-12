/**
 * ARCHIVED tenant masking: the archived state must be indistinguishable from
 * an unknown slug — same 404, byte-identical body `{"error":"Unknown tenant"}`
 * (no tenant-exists oracle), on header- and host-bound probes, before auth
 * matters. Exercises the REAL tenantMiddleware; only prisma is mocked
 * (tenantService reads the Tenant row on raw prisma).
 */
import request from 'supertest';
import express, { Request, Response } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../../prisma';
import { tenantMiddleware, clearTenantCache } from '../../middleware/tenant';

process.env.CLOUD_MODE = '1';
process.env.TENANT_DOMAIN_SUFFIX = '.mask.test';

jest.mock('../../prisma', () => ({ prisma: mockDeep<PrismaClient>() }));
const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

const ARCHIVED_SLUG = 'old-venue';
const DISABLED_SLUG = 'paused-venue';
const ACTIVE_SLUG = 'live-venue';

const TENANT_ROWS: Record<string, { id: number; slug: string; status: string; accessUntil: Date | null }> = {
  [ACTIVE_SLUG]: { id: 1, slug: ACTIVE_SLUG, status: 'ACTIVE', accessUntil: null },
  [DISABLED_SLUG]: { id: 2, slug: DISABLED_SLUG, status: 'DISABLED', accessUntil: null },
  [ARCHIVED_SLUG]: { id: 3, slug: ARCHIVED_SLUG, status: 'ARCHIVED', accessUntil: null },
};

const app = express();
app.use(tenantMiddleware);
// A stub authenticated route: if the middleware lets a request through, the
// probe would see 200/401 — anything but the masked 404 is a failure.
app.get('/api/products', (_req: Request, res: Response) => res.json({ ok: true }));
app.post('/api/users/login', (_req: Request, res: Response) => res.json({ ok: true }));

const prevCloud = process.env.CLOUD_MODE;
const prevSuffix = process.env.TENANT_DOMAIN_SUFFIX;
afterAll(() => {
  process.env.CLOUD_MODE = prevCloud;
  if (prevSuffix === undefined) delete process.env.TENANT_DOMAIN_SUFFIX;
  else process.env.TENANT_DOMAIN_SUFFIX = prevSuffix;
});

beforeEach(() => {
  clearTenantCache();
  (mockedPrisma.tenant.findUnique as jest.Mock).mockImplementation(({ where }: any) =>
    Promise.resolve(TENANT_ROWS[where.slug] ?? null)
  );
});

const masked = (res: request.Response) => {
  expect(res.status).toBe(404);
  expect(res.text).toBe('{"error":"Unknown tenant"}');
  expect(res.headers['content-type']).toMatch(/application\/json/);
};

describe('ARCHIVED tenant — masked 404 byte-identity', () => {
  it('unknown, DISABLED and ARCHIVED slugs produce byte-identical 404s (header probe)', async () => {
    const unknown = await request(app).get('/api/products').set('x-tenant-slug', 'never-existed');
    const disabled = await request(app).get('/api/products').set('x-tenant-slug', DISABLED_SLUG);
    const archived = await request(app).get('/api/products').set('x-tenant-slug', ARCHIVED_SLUG);

    masked(unknown);
    masked(disabled);
    masked(archived);
    // Byte identity across all three states.
    expect(archived.text).toBe(unknown.text);
    expect(archived.text).toBe(disabled.text);
    expect(archived.headers['content-type']).toBe(disabled.headers['content-type']);
  });

  it('host-based probe of an archived slug is masked identically', async () => {
    const archivedHost = await request(app).get('/api/products').set('Host', `${ARCHIVED_SLUG}.mask.test`);
    const unknownHost = await request(app).get('/api/products').set('Host', 'ghost.mask.test');
    masked(archivedHost);
    masked(unknownHost);
    expect(archivedHost.text).toBe(unknownHost.text);
  });

  it('cross-tenant probe: valid-token request carrying an archived x-tenant-slug is masked BEFORE auth matters', async () => {
    // No authenticateToken is even mounted — the masked 404 happens first, so
    // a stolen tenant-A token learns nothing about archived tenant B.
    const res = await request(app)
      .get('/api/products')
      .set('Authorization', 'Bearer some-valid-tenant-a-token')
      .set('x-tenant-slug', ARCHIVED_SLUG);
    masked(res);
  });

  it('login on an archived tenant host is masked 404 (not 401, not the login handler)', async () => {
    const res = await request(app)
      .post('/api/users/login')
      .set('Host', `${ARCHIVED_SLUG}.mask.test`)
      .send({ username: 'someone', password: 'whatever' });
    masked(res);
  });

  it('login on the apex (no slug) still reaches the login handler (pre-binding owner path unaffected)', async () => {
    const res = await request(app)
      .post('/api/users/login')
      .set('Host', 'assopos.cloud')
      .send({ email: 'owner@example.com', password: 'whatever' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('tenant-side tenant-export on an archived host is masked before the route runs', async () => {
    const res = await request(app)
      .get('/api/backup/local/tenant-export')
      .set('Host', `${ARCHIVED_SLUG}.mask.test`);
    masked(res);
  });

  it('the ACTIVE tenant is NOT masked (control: probe reaches the stub route)', async () => {
    const res = await request(app).get('/api/products').set('x-tenant-slug', ACTIVE_SLUG);
    expect(res.status).toBe(200);
  });
});
