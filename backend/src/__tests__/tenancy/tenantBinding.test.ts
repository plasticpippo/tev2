process.env.CLOUD_MODE = '1';
process.env.TENANT_DOMAIN_SUFFIX = '.assopos.cloud';

import { tenantMiddleware, clearTenantCache } from '../../middleware/tenant';
import { getTenantBySlug } from '../../services/tenantService';
import { getTenantContext } from '../../services/tenantContext';

jest.mock('../../services/tenantService', () => {
  const actual = jest.requireActual('../../services/tenantService');
  return {
    getTenantBySlug: jest.fn(),
    TENANT_STATUS: actual.TENANT_STATUS,
    isTenantBlocked: actual.isTenantBlocked,
  };
});

const fakeRes = () => {
  const r: any = { statusCode: 0, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: any) => { r.body = b; return r; };
  return r;
};

const alpha = { id: 54, slug: 'alpha', name: 'Alpha Bar', status: 'ACTIVE' };

describe('tenantMiddleware — machine binding header (apex cloud)', () => {
  beforeEach(() => { jest.clearAllMocks(); clearTenantCache(); });

  test('x-tenant-slug resolves the tenant on the bare apex host', async () => {
    (getTenantBySlug as jest.Mock).mockResolvedValue(alpha);
    const res = fakeRes();
    let ctx: number | null | undefined;
    await tenantMiddleware(
      { path: '/api/products', headers: { host: 'assopos.cloud', 'x-tenant-slug': 'alpha' } } as any,
      res,
      () => { ctx = getTenantContext(); }
    );
    expect(res.statusCode).toBe(0); // next() called, no 404
    expect(ctx).toBe(54);
  });

  test('header overrides a DIFFERENT subdomain host', async () => {
    (getTenantBySlug as jest.Mock).mockResolvedValue(alpha);
    const res = fakeRes();
    await tenantMiddleware(
      { path: '/api/products', headers: { host: 'beta.assopos.cloud', 'x-tenant-slug': 'alpha' } } as any,
      res,
      () => {}
    );
    expect(getTenantBySlug).toHaveBeenCalledWith('alpha');
  });

  test('unbound machine: non-login paths 404, login paths pass through with null context', async () => {
    const res404 = fakeRes();
    await tenantMiddleware(
      { path: '/api/products', headers: { host: 'assopos.cloud' } } as any,
      res404,
      () => {}
    );
    expect(res404.statusCode).toBe(404);

    let ctx: number | null | undefined;
    const resLogin = fakeRes();
    await tenantMiddleware(
      { path: '/api/users/login', headers: { host: 'assopos.cloud' } } as any,
      resLogin,
      // F-07: the context is still null on PASS_NULL_PATHS, but the getter now
      // fails closed — a null context surfaces as TenantContextMissingError.
      () => {
        try {
          ctx = getTenantContext();
        } catch {
          ctx = null;
        }
      }
    );
    expect(resLogin.statusCode).toBe(0);
    expect(ctx).toBeNull();
  });

  test('/api/health/pdfs no longer bypasses tenant resolution: no slug → 404, valid slug → tenant context', async () => {
    // F-#2: removed from BYPASS_PATHS so the route can't run with a null
    // context and read platform-wide receipt/invoice metadata.
    const res404 = fakeRes();
    await tenantMiddleware(
      { path: '/api/health/pdfs', headers: { host: 'assopos.cloud' } } as any,
      res404,
      () => {}
    );
    expect(res404.statusCode).toBe(404);

    (getTenantBySlug as jest.Mock).mockResolvedValue(alpha);
    const resBound = fakeRes();
    let ctx: number | null | undefined;
    await tenantMiddleware(
      { path: '/api/health/pdfs', headers: { host: 'assopos.cloud', 'x-tenant-slug': 'alpha' } } as any,
      resBound,
      () => { ctx = getTenantContext(); }
    );
    expect(resBound.statusCode).toBe(0);
    expect(ctx).toBe(54);
  });

  test('disabled tenant still 404s even on login paths', async () => {
    (getTenantBySlug as jest.Mock).mockResolvedValue({ ...alpha, status: 'DISABLED' });
    const res = fakeRes();
    await tenantMiddleware(
      { path: '/api/users/login', headers: { host: 'assopos.cloud', 'x-tenant-slug': 'alpha' } } as any,
      res,
      () => {}
    );
    expect(res.statusCode).toBe(404);
  });
});
