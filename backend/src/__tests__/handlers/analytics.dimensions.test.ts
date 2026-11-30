import request from 'supertest';
import express from 'express';

// Handler-level suite for the Wave-2 dimension endpoints: contract shapes pass
// through untouched, garbage dates → 400, the 30s TTL cache applies, and
// /compare routes range vs single-day params to the right service call.
// (Money math / status filter / publicId resolution are covered at the service
// level in analyticsService.test.ts.)

let mockCurrentUser: { id: number; publicId: string; username: string; role: string } = {
  id: 5,
  publicId: 'user-5',
  username: 'admin',
  role: 'ADMIN',
};

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: any, _res: any, next: any) => {
    req.user = { ...mockCurrentUser };
    req.tenant = { publicId: 'tenant-aaa' };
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

const loadApp = (ttl?: string) => {
  jest.resetModules();
  if (ttl === undefined) delete process.env.ANALYTICS_CACHE_TTL;
  else process.env.ANALYTICS_CACHE_TTL = ttl;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { analyticsRouter } = require('../../handlers/analytics') as typeof import('../../handlers/analytics');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const dbMock = require('../../db') as { db: { settings: { findFirst: jest.Mock } } };
  const app = express();
  app.use((req: any, _res, next) => {
    req.t = (key: string) => key;
    req.correlationId = 'test';
    next();
  });
  app.use('/api/analytics', analyticsRouter);
  return {
    app,
    db: dbMock.db,
    service: require('../../services/analyticsService') as jest.Mocked<AnalyticsService>,
  };
};

describe('analytics dimension endpoints (Wave 2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { id: 5, publicId: 'user-5', username: 'admin', role: 'ADMIN' };
  });

  afterAll(() => {
    delete process.env.ANALYTICS_CACHE_TTL;
  });

  const goodRange = 'startDate=2026-04-01&endDate=2026-04-30';

  describe('GET /payment-mix', () => {
    it('returns the service result with X-Cache miss then hit', async () => {
      const { app, service } = loadApp('30');
      service.getPaymentMix.mockResolvedValue({
        items: [{ paymentMethod: 'cash', count: 2, gross: 100, tip: 5, net: 95 }],
        summary: { count: 2, gross: 100, tip: 5, net: 95 },
      } as any);

      const first = await request(app).get(`/api/analytics/payment-mix?${goodRange}`);
      expect(first.status).toBe(200);
      expect(first.headers['x-cache']).toBe('miss');
      expect(first.body).toEqual({
        items: [{ paymentMethod: 'cash', count: 2, gross: 100, tip: 5, net: 95 }],
        summary: { count: 2, gross: 100, tip: 5, net: 95 },
      });

      const second = await request(app).get(`/api/analytics/payment-mix?${goodRange}`);
      expect(second.headers['x-cache']).toBe('hit');
      expect(second.text).toBe(first.text);
      expect(service.getPaymentMix).toHaveBeenCalledTimes(1);
    });

    it('400s on missing, malformed or inverted dates', async () => {
      const { app } = loadApp('30');
      expect((await request(app).get('/api/analytics/payment-mix')).status).toBe(400);
      expect((await request(app).get('/api/analytics/payment-mix?startDate=garbage&endDate=2026-04-30')).status).toBe(400);
      expect((await request(app).get('/api/analytics/payment-mix?startDate=2026-04-30&endDate=2026-04-01')).status).toBe(400);
    });
  });

  describe('GET /staff-performance', () => {
    it('passes through publicId items and is cached', async () => {
      const { app, service } = loadApp('30');
      service.getStaffPerformance.mockResolvedValue({
        items: [{ userId: '11111111-1111-1111-1111-111111111111', userName: 'Alice', txCount: 4, gross: 200, tip: 20, avgTx: 50 }],
      } as any);

      const first = await request(app).get(`/api/analytics/staff-performance?${goodRange}`);
      expect(first.status).toBe(200);
      expect(first.headers['x-cache']).toBe('miss');
      expect(first.body.items[0].userId).toBe('11111111-1111-1111-1111-111111111111');

      const second = await request(app).get(`/api/analytics/staff-performance?${goodRange}`);
      expect(second.headers['x-cache']).toBe('hit');
      expect(service.getStaffPerformance).toHaveBeenCalledTimes(1);
    });

    it('400s on garbage dates', async () => {
      const { app } = loadApp('30');
      expect((await request(app).get(`/api/analytics/staff-performance?startDate=2026-04-01`)).status).toBe(400);
      expect((await request(app).get(`/api/analytics/staff-performance?startDate=nope&endDate=nope`)).status).toBe(400);
    });
  });

  describe('GET /till-sales', () => {
    it('passes through stringified till ids and is cached', async () => {
      const { app, service } = loadApp('30');
      service.getTillSales.mockResolvedValue({
        items: [{ tillId: '1', tillName: 'Bar', txCount: 6, gross: 300 }],
      } as any);

      const first = await request(app).get(`/api/analytics/till-sales?${goodRange}`);
      expect(first.status).toBe(200);
      expect(first.headers['x-cache']).toBe('miss');
      expect(first.body.items[0].tillId).toBe('1');

      const second = await request(app).get(`/api/analytics/till-sales?${goodRange}`);
      expect(second.headers['x-cache']).toBe('hit');
      expect(service.getTillSales).toHaveBeenCalledTimes(1);
    });

    it('400s on missing dates', async () => {
      const { app } = loadApp('30');
      expect((await request(app).get('/api/analytics/till-sales')).status).toBe(400);
    });
  });

  describe('GET /compare with ranges', () => {
    const ranges = 'startDate1=2026-04-01&endDate1=2026-04-07&startDate2=2026-03-25&endDate2=2026-03-31';

    it('routes the four range params to compareHourlySalesRanges', async () => {
      const { app, service, db } = loadApp('30');
      db.settings.findFirst.mockResolvedValue({ autoStartTime: '05:00', businessDayEndHour: null });
      service.compareHourlySalesRanges.mockResolvedValue({ ok: 1 } as any);

      const res = await request(app).get(`/api/analytics/compare?${ranges}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: 1 });
      expect(service.compareHourlySalesRanges).toHaveBeenCalledWith(
        '2026-04-01', '2026-04-07', '2026-03-25', '2026-03-31',
        expect.objectContaining({ autoStartTime: expect.any(String) })
      );
      expect(service.compareHourlySales).not.toHaveBeenCalled();
    });

    it('keeps the old date1/date2 params working as single-day compares', async () => {
      const { app, service, db } = loadApp('30');
      db.settings.findFirst.mockResolvedValue({ autoStartTime: '05:00', businessDayEndHour: null });
      service.compareHourlySales.mockResolvedValue({ ok: 2 } as any);

      const res = await request(app).get('/api/analytics/compare?date1=2026-04-01&date2=2026-04-02');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: 2 });
      expect(service.compareHourlySales).toHaveBeenCalledWith('2026-04-01', '2026-04-02', expect.anything());
      expect(service.compareHourlySalesRanges).not.toHaveBeenCalled();
    });

    it('400s on partial range params, malformed dates or inverted ranges', async () => {
      const { app } = loadApp('30');
      expect((await request(app).get('/api/analytics/compare?startDate1=2026-04-01&endDate1=2026-04-07')).status).toBe(400);
      expect((await request(app).get(`/api/analytics/compare?startDate1=bad&endDate1=2026-04-07&startDate2=2026-03-25&endDate2=2026-03-31`)).status).toBe(400);
      expect((await request(app).get('/api/analytics/compare?startDate1=2026-04-07&endDate1=2026-04-01&startDate2=2026-03-25&endDate2=2026-03-31')).status).toBe(400);
    });
  });
});
