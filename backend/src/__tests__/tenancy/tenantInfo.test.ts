// GET /api/tenant-info must answer in single-tenant (self-hosted) mode too:
// the login screen reads staffLoginMode from it before any token exists. The
// self-hosted tenant middleware only sets req.tenantId (no Tenant row) — the
// handler falls back to it instead of 404-ing like an unresolved cloud host.
delete process.env.CLOUD_MODE;

import { tenantInfoHandler } from '../../handlers/tenantInfo';
import { prisma } from '../../prisma';

jest.mock('../../prisma', () => ({
  prisma: { settings: { findUnique: jest.fn() } },
}));
// Only the pure mode mapper is needed from the users handler; the module
// pulls the whole auth/service graph (covered by its own suites).
jest.mock('../../handlers/users', () => ({
  mapLegacyStaffLoginMode: (stored: string) => stored,
}));
jest.mock('../../utils/logger', () => ({ logError: jest.fn(), logInfo: jest.fn() }));

const findUnique = prisma.settings.findUnique as jest.Mock;

const fakeRes = () => {
  const r: any = { statusCode: 0, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: any) => { r.body = b; return r; };
  return r;
};

describe('tenantInfoHandler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.CLOUD_MODE;
  });

  test('single-tenant: falls back to req.tenantId and returns the staff login mode', async () => {
    findUnique.mockResolvedValue({ staffLoginMode: 'PIN' });
    const res = fakeRes();
    await tenantInfoHandler({ tenantId: 1 } as any, res);
    expect(res.statusCode).toBe(0); // 2xx path — no status() override
    expect(findUnique).toHaveBeenCalledWith({ where: { tenantId: 1 }, select: { staffLoginMode: true } });
    expect(res.body).toEqual({ staffLoginMode: 'PIN', cloudMode: false });
  });

  test('cloud: uses the resolved tenant row for the lookup and the slug', async () => {
    findUnique.mockResolvedValue(null);
    const res = fakeRes();
    await tenantInfoHandler({ tenant: { id: 5, slug: 'pippo' } } as any, res);
    expect(findUnique).toHaveBeenCalledWith({ where: { tenantId: 5 }, select: { staffLoginMode: true } });
    expect(res.body).toEqual({ slug: 'pippo', staffLoginMode: 'PASSWORD', cloudMode: false });
  });

  test('no resolved tenant at all → 404, no lookup', async () => {
    const res = fakeRes();
    await tenantInfoHandler({} as any, res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Unknown tenant' });
    expect(findUnique).not.toHaveBeenCalled();
  });
});
