import request from 'supertest';
import express from 'express';

// Mutable per-request auth context — the REAL authenticateToken/requireAdmin
// still run in production; here we stub them so tests can vary tenant/role/
// user identity and assert the cache keys are scoped by all of them.
let mockCurrentUser: { id: number; publicId: string; username: string; role: string } = {
  id: 5,
  publicId: 'user-5',
  username: 'admin',
  role: 'ADMIN',
};
let mockTenantPublicId: string | undefined = 'tenant-aaa';
let authCalls = 0;

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: any, _res: any, next: any) => {
    authCalls += 1;
    req.user = { ...mockCurrentUser };
    if (mockTenantPublicId !== undefined) req.tenant = { publicId: mockTenantPublicId };
    next();
  },
}));

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: any, _res: any, next: any) => next(),
  isAdminRole: (role: string | undefined) => role === 'ADMIN' || role === 'Admin',
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../../services/analyticsService', () => ({
  aggregateProductPerformance: jest.fn(),
  aggregateHourlySales: jest.fn(),
  compareHourlySales: jest.fn(),
  compareHourlySalesRanges: jest.fn(),
  getProfitSummary: jest.fn(),
  getProfitComparison: jest.fn(),
  getMarginByCategory: jest.fn(),
  getMarginByProduct: jest.fn(),
  getMarginTrend: jest.fn(),
  getProfitDashboard: jest.fn(),
  getPaymentMix: jest.fn(),
  getStaffPerformance: jest.fn(),
  getTillSales: jest.fn(),
}));

jest.mock('../../db', () => ({
  db: { settings: { findFirst: jest.fn() } },
}));

jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
}));

type AnalyticsService = typeof import('../../services/analyticsService');

// fresh module per TTL config: CACHE_TTL_SECONDS is parsed once at module load
const loadApp = (ttl?: string) => {
  jest.resetModules();
  if (ttl === undefined) delete process.env.ANALYTICS_CACHE_TTL;
  else process.env.ANALYTICS_CACHE_TTL = ttl;
  authCalls = 0;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { analyticsRouter } = require('../../handlers/analytics') as typeof import('../../handlers/analytics');
  const app = express();
  app.use((req: any, _res, next) => {
    req.t = (key: string) => key;
    req.correlationId = 'test';
    next();
  });
  app.use('/api/analytics', analyticsRouter);
  return {
    app,
    service: require('../../services/analyticsService') as jest.Mocked<AnalyticsService>,
  };
};

const setUser = (partial: Partial<typeof mockCurrentUser>) => {
  mockCurrentUser = { ...mockCurrentUser, ...partial };
};

describe('analytics GET response cache', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    mockCurrentUser = { id: 5, publicId: 'user-5', username: 'admin', role: 'ADMIN' };
    mockTenantPublicId = 'tenant-aaa';
  });

  afterAll(() => {
    delete process.env.ANALYTICS_CACHE_TTL;
  });

  it('serves the second identical request from cache without re-running the service', async () => {
    const { app, service } = loadApp('30');
    service.getProfitSummary.mockResolvedValue({ netProfit: 100, revenue: 500 } as any);

    const first = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    const second = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

    expect(first.status).toBe(200);
    expect(first.headers['x-cache']).toBe('miss');
    expect(first.headers['content-type']).toMatch(/application\/json/);
    expect(second.status).toBe(200);
    expect(second.headers['x-cache']).toBe('hit');
    expect(second.headers['content-type']).toMatch(/application\/json/);
    expect(second.text).toBe(first.text);
    expect(service.getProfitSummary).toHaveBeenCalledTimes(1);
    // auth + role middleware MUST still run on the cache hit
    expect(authCalls).toBe(2);
  });

  it('keys by tenant: another tenant gets its own entry', async () => {
    const { app, service } = loadApp('30');
    service.getProfitSummary.mockResolvedValue({ netProfit: 1 } as any);

    await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    mockTenantPublicId = 'tenant-bbb';
    const otherTenant = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

    expect(otherTenant.headers['x-cache']).toBe('miss');
    expect(service.getProfitSummary).toHaveBeenCalledTimes(2);
  });

  it('keys by user id: another user gets a miss', async () => {
    const { app, service } = loadApp('30');
    service.getProfitSummary.mockResolvedValue({ netProfit: 1 } as any);

    await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    setUser({ id: 9, publicId: 'user-9' });
    const otherUser = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

    expect(otherUser.headers['x-cache']).toBe('miss');
    expect(service.getProfitSummary).toHaveBeenCalledTimes(2);
  });

  it('keys by role: same user with a different role gets a miss', async () => {
    const { app, service } = loadApp('30');
    service.getProfitSummary.mockResolvedValue({ netProfit: 1 } as any);

    await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    setUser({ role: 'OWNER' });
    const otherRole = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

    expect(otherRole.headers['x-cache']).toBe('miss');
    expect(service.getProfitSummary).toHaveBeenCalledTimes(2);
  });

  it('keys by full query string, order-insensitively', async () => {
    const { app, service } = loadApp('30');
    service.getProfitSummary.mockImplementation(async (_s: string, e: string) => ({ end: e }) as any);

    const a = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    const reordered = await request(app).get('/api/analytics/profit-summary?endDate=2026-01-31&startDate=2026-01-01');
    const different = await request(app).get('/api/analytics/profit-summary?startDate=2026-02-01&endDate=2026-02-28');

    expect(reordered.headers['x-cache']).toBe('hit');
    expect(JSON.parse(reordered.text)).toEqual({ end: '2026-01-31' });
    expect(different.headers['x-cache']).toBe('miss');
    // one call per distinct query
    expect(service.getProfitSummary).toHaveBeenCalledTimes(2);
  });

  it('expires after TTL and re-runs the handler', async () => {
    const { app, service } = loadApp('1');
    service.getProfitSummary.mockResolvedValue({ netProfit: 1 } as any);

    const realNow = Date.now;
    let shiftMs = 0;
    const spy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + shiftMs);
    try {
      const first = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
      shiftMs = 1100; // > TTL (1s)
      const second = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

      expect(first.headers['x-cache']).toBe('miss');
      expect(second.headers['x-cache']).toBe('miss');
      expect(service.getProfitSummary).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('ANALYTICS_CACHE_TTL unset defaults to 30s (cache ON per owner decision)', async () => {
    const { app, service } = loadApp(undefined);
    service.getProfitSummary.mockResolvedValue({ netProfit: 1 } as any);

    await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    const second = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

    expect(second.headers['x-cache']).toBe('hit');
    expect(service.getProfitSummary).toHaveBeenCalledTimes(1);
  });

  it('ANALYTICS_CACHE_TTL=0 disables the cache entirely', async () => {
    const { app, service } = loadApp('0');
    service.getProfitSummary.mockResolvedValue({ netProfit: 1 } as any);

    const first = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    const second = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

    expect(first.headers['x-cache']).toBeUndefined();
    expect(second.headers['x-cache']).toBeUndefined();
    expect(service.getProfitSummary).toHaveBeenCalledTimes(2);
  });

  it('never caches non-200 responses', async () => {
    const { app, service } = loadApp('30');
    service.getProfitSummary
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ netProfit: 1 } as any);

    const failed = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    const recovered = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');

    expect(failed.status).toBe(500);
    const badParams = await request(app).get('/api/analytics/profit-summary'); // 400 path
    expect(badParams.status).toBe(400);
    expect(recovered.status).toBe(200);
    expect(recovered.headers['x-cache']).toBe('miss'); // error did NOT poison the key
    expect(service.getProfitSummary).toHaveBeenCalledTimes(2);
  });

  it('POST is not served from cache and caches nothing (analytics is GET-only)', async () => {
    const { app, service } = loadApp('30');
    service.getProfitSummary.mockResolvedValue({ netProfit: 1 } as any);

    const post = await request(app).post('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    expect(post.status).toBe(404);
    expect(post.headers['x-cache']).toBeUndefined();

    const get = await request(app).get('/api/analytics/profit-summary?startDate=2026-01-01&endDate=2026-01-31');
    expect(get.headers['x-cache']).toBe('miss'); // POST cached nothing
    expect(get.status).toBe(200);
    expect(service.getProfitSummary).toHaveBeenCalledTimes(1);
  });
});
