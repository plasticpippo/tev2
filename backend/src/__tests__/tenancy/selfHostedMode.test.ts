// Self-hosted / single-tenant mode: CLOUD_MODE unset, TENANT_SLUG fixed.
// The tenant middleware must short-circuit to the implied tenant without any
// Host/header resolution — a rogue x-tenant-slug must never redirect it.
delete process.env.CLOUD_MODE;
process.env.TENANT_SLUG = 'alpha';

import { tenantMiddleware, clearTenantCache } from '../../middleware/tenant';
import { resolveSlugFromHost, getTenantContext } from '../../services/tenantContext';
import { getTenantBySlug } from '../../services/tenantService';

jest.mock('../../services/tenantService', () => ({
  getTenantBySlug: jest.fn(),
  TENANT_STATUS: { ACTIVE: 'ACTIVE', DISABLED: 'DISABLED' },
}));

const fakeRes = () => {
  const r: any = { statusCode: 0, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: any) => { r.body = b; return r; };
  return r;
};

const run = async (req: any) => {
  const res = fakeRes();
  let ctx: number | null | undefined;
  await tenantMiddleware(req, res, () => { ctx = getTenantContext(); });
  return { res, ctx };
};

describe('tenantMiddleware — self-hosted (non-cloud) mode', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearTenantCache();
    delete process.env.CLOUD_MODE;
    process.env.TENANT_SLUG = 'alpha';
  });

  test('no host subdomain, no header → fixed tenant context, no DB lookup', async () => {
    const { res, ctx } = await run({ path: '/api/products', headers: {} } as any);
    expect(res.statusCode).toBe(0); // next() called
    expect(ctx).toBe(1); // implied single-tenant context
    expect(getTenantBySlug).not.toHaveBeenCalled(); // no host resolution at all
  });

  test('rogue x-tenant-slug: beta header is IGNORED — context stays fixed', async () => {
    const { res, ctx } = await run({
      path: '/api/products',
      headers: { host: 'alpha.assopos.cloud', 'x-tenant-slug': 'beta' },
    } as any);
    expect(res.statusCode).toBe(0);
    expect(ctx).toBe(1);
    expect(getTenantBySlug).not.toHaveBeenCalled(); // header never reached resolution
  });

  test('login still passes through with the fixed tenant context', async () => {
    const { res, ctx } = await run({
      path: '/api/users/login',
      method: 'POST',
      headers: { host: 'localhost' },
    } as any);
    expect(res.statusCode).toBe(0);
    expect(ctx).toBe(1);
  });

  test('resolveSlugFromHost: TENANT_SLUG env wins over any host (fixed slug)', () => {
    expect(resolveSlugFromHost(undefined)).toBe('alpha');
    expect(resolveSlugFromHost('beta.assopos.cloud')).toBe('alpha');
    expect(resolveSlugFromHost('assopos.cloud')).toBe('alpha');
  });
});
