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
  resolveUserIdByPublicId: (...args: any[]) => resolveUser(...args),
}));

jest.mock('../../services/tenantContext', () => ({
  getTenantContext: jest.fn(() => 'tenant-aaa'),
}));

const findManyClosings = jest.fn();
const findFirstClosings = jest.fn();
const findManyUsers = jest.fn();
const findUserUnique = jest.fn();
const findSettings = jest.fn();
const createClosing = jest.fn();
const updateSettings = jest.fn();
const runTransaction = jest.fn();
const resolveUser = jest.fn();
const calcSummary = jest.fn();

jest.mock('../../db', () => ({
  db: {
    dailyClosing: {
      findMany: (...args: any[]) => findManyClosings(...args),
      findFirst: (...args: any[]) => findFirstClosings(...args),
    },
    user: {
      findMany: (...args: any[]) => findManyUsers(...args),
      findUnique: (...args: any[]) => findUserUnique(...args),
    },
    settings: { findFirst: (...args: any[]) => findSettings(...args) },
    $transaction: (cb: any) => runTransaction(cb),
  },
}));

jest.mock('../../services/dailyClosingService', () => ({
  calculateDailyClosingSummary: (...args: any[]) => calcSummary(...args),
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
  app.use(express.json()); // POST bodies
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

  describe('dateFrom/dateTo validation + expansion (bugs 028/025)', () => {
    it.each(['garbage', '2026/12/21', '21-12-2026', '2026-13-45T00:00:00Z', '123'])(
      'rejects invalid dateFrom=%p with 400 and never queries',
      async (bad) => {
        const app = loadApp('0');
        const res = await request(app).get(`/api/daily-closings?dateFrom=${encodeURIComponent(bad)}`);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('errors:analytics.invalidDateFormat');
        expect(findManyClosings).not.toHaveBeenCalled();
      }
    );

    it('accepts date-only and full ISO timestamps (200, single-sided still fine)', async () => {
      const app = loadApp('0');
      expect((await request(app).get('/api/daily-closings?dateFrom=2026-12-01')).status).toBe(200);
      expect((await request(app).get('/api/daily-closings?dateTo=2026-12-21T14:50:00.000Z')).status).toBe(200);
      expect(findManyClosings).toHaveBeenCalledTimes(2);
    });

    it('date-only bounds expand to LOCAL start/end-of-day so a 14:50 closing falls inside', async () => {
      const app = loadApp('0');
      await request(app).get('/api/daily-closings?dateFrom=2026-12-21&dateTo=2026-12-21');
      const { gte, lte } = findManyClosings.mock.calls[0][0].where.closedAt;
      expect([gte.getHours(), gte.getMinutes(), gte.getSeconds(), gte.getMilliseconds()]).toEqual([0, 0, 0, 0]);
      expect([lte.getHours(), lte.getMinutes(), lte.getSeconds(), lte.getMilliseconds()]).toEqual([23, 59, 59, 999]);
      // a closing at 14:50 that day is inside the window
      const closingAt = new Date(2026, 11, 21, 14, 50);
      expect(gte.getTime()).toBeLessThanOrEqual(closingAt.getTime());
      expect(closingAt.getTime()).toBeLessThanOrEqual(lte.getTime());
    });

    it('full ISO dateTo passes through unchanged (no expansion)', async () => {
      const app = loadApp('0');
      await request(app).get('/api/daily-closings?dateTo=2026-12-21T14:50:00.000Z');
      const where = findManyClosings.mock.calls[0][0].where;
      expect(where.closedAt.lte).toEqual(new Date('2026-12-21T14:50:00.000Z'));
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

describe('POST /api/daily-closings', () => {
  const CLOSED_AT = '2026-12-21T18:00:00.000Z';
  const post = (app: express.Express) =>
    request(app).post('/api/daily-closings').send({ closedAt: CLOSED_AT, userId: 'user-5' });

  // findFirst is called twice: guard (closedAt >= day start) and previous
  // closing (closedAt < day start) — discriminate on the where shape.
  const findFirstAs = (guard: any, previous: any) =>
    findFirstClosings.mockImplementation(({ where }: any) =>
      Promise.resolve(where.closedAt.gte !== undefined ? guard : previous)
    );

  beforeEach(() => {
    jest.clearAllMocks();
    findSettings.mockResolvedValue({ taxMode: 'inclusive', autoStartTime: '16:00', lastManualClose: null });
    findFirstAs(null, null);
    resolveUser.mockResolvedValue(5);
    calcSummary.mockResolvedValue({
      transactions: 3, netSales: 100, grossSales: 100,
      totalDiscounts: 0, totalTax: 0, totalTips: 0, paymentMethods: {}, tills: {},
    });
    runTransaction.mockImplementation(async (cb: any) =>
      cb({
        // The guard/summary reads moved INSIDE the transaction — the tx client
        // now serves dailyClosing.findFirst too (same discriminator mock).
        dailyClosing: {
          findFirst: (...a: any[]) => findFirstClosings(...a),
          create: (...a: any[]) => createClosing(...a),
        },
        settings: { updateMany: (...a: any[]) => updateSettings(...a) },
      })
    );
    createClosing.mockImplementation((args: any) => ({
      id: 42, userId: 5, closedAt: args.data.closedAt, createdAt: args.data.closedAt, summary: args.data.summary,
    }));
    findUserUnique.mockResolvedValue({ id: 5, name: 'Ada' });
  });

  it('sweeps from the LAST CLOSE, not the cutoff: the missed-days gap is included (bug 027)', async () => {
    const app = loadApp('0');
    const lastClose = new Date('2026-12-19T20:00:00.000Z'); // earlier than the 12-21 cutoff start
    findSettings.mockResolvedValue({ taxMode: 'inclusive', autoStartTime: '16:00', lastManualClose: lastClose });
    findFirstAs(null, { id: 7, closedAt: lastClose });

    const res = await post(app);

    expect(res.status).toBe(201);
    expect(createClosing).toHaveBeenCalledTimes(1);
    const [sweepStart, sweepEnd] = calcSummary.mock.calls[0];
    expect(sweepStart.getTime()).toBe(lastClose.getTime()); // not the cutoff start
    expect(sweepEnd.getTime()).toBe(Date.parse(CLOSED_AT));
  });

  it('no marker and no previous closing: sweep starts at the cutoff-based business day start', async () => {
    const app = loadApp('0');
    const res = await post(app);
    expect(res.status).toBe(201);
    const sweepStart = calcSummary.mock.calls[0][0] as Date;
    expect([sweepStart.getHours(), sweepStart.getMinutes()]).toEqual([16, 0]); // local cutoff
  });

  it('existing 409 same-day guard still passes (cutoff-based scope unchanged)', async () => {
    const app = loadApp('0');
    const guardClosing = { id: 7, closedAt: new Date('2026-12-21T17:00:00.000Z') };
    findFirstAs(guardClosing, null);

    const res = await post(app);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('errors:dailyClosings.alreadyExists');
    expect(res.body.existingId).toBe(7);
    expect(res.body.existingClosedAt).toBe(guardClosing.closedAt.toISOString());
    expect(calcSummary).not.toHaveBeenCalled();
    expect(createClosing).not.toHaveBeenCalled();
  });

  it('409 nothingToClose: second close past the cutoff with zero txns since the last close (bug 026)', async () => {
    const app = loadApp('0');
    const lastClose = new Date('2026-12-20T20:00:00.000Z');
    findSettings.mockResolvedValue({ taxMode: 'inclusive', autoStartTime: '16:00', lastManualClose: lastClose });
    findFirstAs(null, { id: 7, closedAt: lastClose });
    calcSummary.mockResolvedValue({
      transactions: 0, netSales: 0, grossSales: 0,
      totalDiscounts: 0, totalTax: 0, totalTips: 0, paymentMethods: {}, tills: {},
    });

    const res = await post(app);

    expect(res.status).toBe(409);
    expect(res.body.reason).toBe('nothingToClose');
    expect(res.body.existingClosedAt).toBe(lastClose.toISOString());
    expect(createClosing).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('first-ever close with zero txns still succeeds 201 (no previous closing → no rejection)', async () => {
    const app = loadApp('0');
    calcSummary.mockResolvedValue({
      transactions: 0, netSales: 0, grossSales: 0,
      totalDiscounts: 0, totalTax: 0, totalTips: 0, paymentMethods: {}, tills: {},
    });

    const res = await post(app);

    expect(res.status).toBe(201);
    expect(createClosing).toHaveBeenCalledTimes(1);
    expect(res.body.id).toBe(42);
  });
});
