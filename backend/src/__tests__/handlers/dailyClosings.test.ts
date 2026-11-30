import request from 'supertest';
import express from 'express';

// Real authenticateToken/requireAdmin stubbed so tests can vary tenant/user
// and assert cache keys stay scoped (same pattern as analytics.cache.test.ts).
let mockCurrentUser: { id: number; publicId: string; username: string; role: string } = {
  id: 5,
  publicId: 'user-5',
  username: 'admin',
  role: 'ADMIN',
};
let mockTenantPublicId: string | undefined = 'tenant-aaa';

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: any, _res: any, next: any) => {
    req.user = { ...mockCurrentUser };
    if (mockTenantPublicId !== undefined) req.tenant = { publicId: mockTenantPublicId };
    next();
  },
}));

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../../services/userLookup', () => ({
  resolveUserIdByPublicId: jest.fn(),
}));

jest.mock('../../services/tenantContext', () => ({
  getTenantContext: jest.fn(() => 'tenant-aaa'),
}));

const findManyClosings = jest.fn();
const findManyUsers = jest.fn();

jest.mock('../../db', () => ({
  db: {
    dailyClosing: { findMany: (...args: any[]) => findManyClosings(...args) },
    user: { findMany: (...args: any[]) => findManyUsers(...args) },
  },
}));

type HandlerModule = typeof import('../../handlers/dailyClosings');

// fresh module per TTL config: CACHE_TTL_SECONDS is parsed once at module load
const loadApp = (ttl?: string) => {
  jest.resetModules();
  if (ttl === undefined) delete process.env.ANALYTICS_CACHE_TTL;
  else process.env.ANALYTICS_CACHE_TTL = ttl;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { dailyClosingsRouter } = require('../../handlers/dailyClosings') as HandlerModule;
  const app = express();
  app.use((req: any, _res, next) => {
    req.t = (key: string) => key;
    req.correlationId = 'test';
    next();
  });
  app.use('/api/daily-closings', dailyClosingsRouter);
  return app;
};

const closingRow = (id: number, userId: number, closedAt = '2026-01-02T10:00:00.000Z') => ({
  id,
  userId,
  closedAt: new Date(closedAt),
  createdAt: new Date(closedAt),
  summary: { transactions: 3, netSales: 100 },
});

describe('GET /api/daily-closings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { id: 5, publicId: 'user-5', username: 'admin', role: 'ADMIN' };
    mockTenantPublicId = 'tenant-aaa';
    findManyClosings.mockResolvedValue([]);
    findManyUsers.mockResolvedValue([]);
  });

  afterAll(() => {
    delete process.env.ANALYTICS_CACHE_TTL;
  });

  describe('batched user lookups', () => {
    it('resolves userName via ONE user.findMany for many rows (no per-row lookups)', async () => {
      const app = loadApp('0'); // cache off: every request hits the DB path
      findManyClosings.mockResolvedValue([
        closingRow(1, 10),
        closingRow(2, 10),
        closingRow(3, 20),
        closingRow(4, 30),
      ]);
      findManyUsers.mockResolvedValue([{ id: 10, name: 'Ada' }, { id: 20, name: 'Bo' }]);

      const res = await request(app).get('/api/daily-closings');

      expect(res.status).toBe(200);
      expect(findManyUsers).toHaveBeenCalledTimes(1);
      expect(findManyUsers).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: [10, 20, 30] } } })
      );
      const body = res.body as any[];
      expect(body).toHaveLength(4);
      expect(body.find((c) => c.id === 1).userName).toBe('Ada');
      expect(body.find((c) => c.id === 3).userName).toBe('Bo');
      // unknown user falls back to the i18n key
      expect(body.find((c) => c.id === 4).userName).toBe('common:unknownUser');
    });

    it('skips the user query entirely when there are no closings', async () => {
      const app = loadApp('0');
      const res = await request(app).get('/api/daily-closings');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
      expect(findManyUsers).not.toHaveBeenCalled();
    });
  });

  describe('days query param', () => {
    it('no param keeps current behavior: no closedAt days filter', async () => {
      const app = loadApp('0');
      await request(app).get('/api/daily-closings');
      expect(findManyClosings).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} })
      );
    });

    it('?days=7 filters closedAt >= now - 7d server-side', async () => {
      const app = loadApp('0');
      const before = Date.now();
      await request(app).get('/api/daily-closings?days=7');
      const after = Date.now();

      const where = findManyClosings.mock.calls[0][0].where;
      const gte = where.closedAt.gte as Date;
      expect(gte.getTime()).toBeGreaterThanOrEqual(before - 7 * 24 * 60 * 60 * 1000 - 1000);
      expect(gte.getTime()).toBeLessThanOrEqual(after - 7 * 24 * 60 * 60 * 1000 + 1000);
    });

    it.each(['abc', '0', '-3', '91', '7.5', ''])(
      'rejects invalid days=%p with 400 and never queries',
      async (days) => {
        const app = loadApp('0');
        const res = await request(app).get(`/api/daily-closings?days=${encodeURIComponent(days)}`);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('errors:dailyClosings.invalidDays');
        expect(findManyClosings).not.toHaveBeenCalled();
      }
    );

    it('accepts boundary values 1 and 90', async () => {
      const app = loadApp('0');
      expect((await request(app).get('/api/daily-closings?days=1')).status).toBe(200);
      expect((await request(app).get('/api/daily-closings?days=90')).status).toBe(200);
    });

    it('days and dateFrom combine: the later bound wins', async () => {
      const app = loadApp('0');
      // dateFrom more recent than the 90-day cutoff → dateFrom kept
      await request(app).get('/api/daily-closings?dateFrom=2026-11-01&days=90');
      const where = findManyClosings.mock.calls[0][0].where;
      expect(where.closedAt.gte).toEqual(new Date('2026-11-01'));
    });
  });

  describe('30s TTL cache (same pattern as analytics)', () => {
    it('serves the second identical request from cache without re-querying', async () => {
      const app = loadApp('30');
      findManyClosings.mockResolvedValue([closingRow(1, 10)]);
      findManyUsers.mockResolvedValue([{ id: 10, name: 'Ada' }]);

      const first = await request(app).get('/api/daily-closings?days=7');
      const second = await request(app).get('/api/daily-closings?days=7');

      expect(first.headers['x-cache']).toBe('miss');
      expect(second.status).toBe(200);
      expect(second.headers['x-cache']).toBe('hit');
      expect(second.text).toBe(first.text);
      expect(findManyClosings).toHaveBeenCalledTimes(1);
    });

    it('keys by query: days=7 vs days=30 are separate entries', async () => {
      const app = loadApp('30');
      await request(app).get('/api/daily-closings?days=7');
      await request(app).get('/api/daily-closings?days=30');
      expect(findManyClosings).toHaveBeenCalledTimes(2);
    });

    it('keys by tenant: another tenant gets its own entry', async () => {
      const app = loadApp('30');
      await request(app).get('/api/daily-closings');
      mockTenantPublicId = 'tenant-bbb';
      const other = await request(app).get('/api/daily-closings');
      expect(other.headers['x-cache']).toBe('miss');
      expect(findManyClosings).toHaveBeenCalledTimes(2);
    });

    it('ANALYTICS_CACHE_TTL unset defaults to 30s (cache ON)', async () => {
      const app = loadApp(undefined);
      await request(app).get('/api/daily-closings');
      const second = await request(app).get('/api/daily-closings');
      expect(second.headers['x-cache']).toBe('hit');
      expect(findManyClosings).toHaveBeenCalledTimes(1);
    });

    it('ANALYTICS_CACHE_TTL=0 disables the cache', async () => {
      const app = loadApp('0');
      await request(app).get('/api/daily-closings');
      const second = await request(app).get('/api/daily-closings');
      expect(second.headers['x-cache']).toBeUndefined();
      expect(findManyClosings).toHaveBeenCalledTimes(2);
    });

    it('expires after TTL and re-runs the handler', async () => {
      const app = loadApp('1');
      const realNow = Date.now;
      let shiftMs = 0;
      const spy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + shiftMs);
      try {
        const first = await request(app).get('/api/daily-closings');
        shiftMs = 1100; // > TTL (1s)
        const second = await request(app).get('/api/daily-closings');
        expect(first.headers['x-cache']).toBe('miss');
        expect(second.headers['x-cache']).toBe('miss');
        expect(findManyClosings).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
    });

    it('never caches 400s', async () => {
      const app = loadApp('30');
      const bad = await request(app).get('/api/daily-closings?days=garbage');
      expect(bad.status).toBe(400);
      const good = await request(app).get('/api/daily-closings?days=7');
      expect(good.status).toBe(200);
      expect(good.headers['x-cache']).toBe('miss');
    });
  });
});
