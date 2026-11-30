import express, { Request, Response } from 'express';
import { db } from '../db';
import { validateAnalyticsParams } from '../utils/validation';
import { aggregateProductPerformance, aggregateHourlySales, compareHourlySales, getProfitSummary, getProfitComparison, getMarginByCategory, getMarginByProduct, getMarginTrend, getProfitDashboard } from '../services/analyticsService';
import { logError } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { getTenantContext } from '../services/tenantContext';

export const analyticsRouter = express.Router();

// ---------------------------------------------------------------------------
// GET response cache for analytics endpoints (dashboard polling).
//
// SECURITY: middleware below (authenticateToken, requireAdmin) ALWAYS runs
// before any cached response is served — this wrapper only memoizes handler
// output for already-authorized requests. Cache keys include tenantId, role
// and userId so one tenant/user-role can never be served another's data.
//
// ANALYTICS_CACHE_TTL (seconds, parsed once at module load): default 30 =
// cache ON for dashboard polling; 0, negative or garbage = disabled =
// behavior identical to no cache. Polled responses may be up to TTL seconds
// stale — data changes (new sales, refunds) appear only after expiry.
// ---------------------------------------------------------------------------
const CACHE_TTL_SECONDS = (() => {
  const n = parseInt(process.env.ANALYTICS_CACHE_TTL?.trim() || '30', 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
})();
// ponytail: fixed ceiling of 256 entries (oldest-inserted evicted); raise or
// move to env only if tenant×endpoint×query cardinality ever approaches it.
const CACHE_MAX_ENTRIES = 256;
const cache = new Map<string, { status: number; body: string; cachedAt: number }>();

const tenantKeyOf = (req: Request): string => {
  const publicId = (req as any).tenant?.publicId;
  if (publicId !== undefined) return String(publicId);
  try {
    return String(getTenantContext());
  } catch {
    return 'none';
  }
};

const cacheKeyOf = (req: Request): string => {
  const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
  return [
    tenantKeyOf(req),
    req.user?.role ?? '',
    String(req.user?.publicId ?? req.user?.id ?? ''),
    req.method,
    req.baseUrl + req.path,
    query.split('&').filter(Boolean).sort().join('&'),
  ].join('|');
};

// Wrap a handler: on hit serve the stored JSON string without re-running the
// handler; on miss run it and store 2xx GET bodies only (errors never cached).
const withAnalyticsCache = (
  handler: (req: Request, res: Response) => Promise<void>
): ((req: Request, res: Response) => Promise<void>) => {
  return async (req, res) => {
    if (CACHE_TTL_SECONDS <= 0 || req.method !== 'GET') {
      await handler(req, res);
      return;
    }
    const key = cacheKeyOf(req);
    const hit = cache.get(key);
    if (hit) {
      if (Date.now() - hit.cachedAt < CACHE_TTL_SECONDS * 1000) {
        res.status(hit.status).set('X-Cache', 'hit').type('application/json').send(hit.body);
        return;
      }
      cache.delete(key); // lazy TTL eviction on access
    }
    const origJson = res.json.bind(res);
    res.json = (payload: any) => {
      res.set('X-Cache', 'miss');
      if (res.statusCode >= 200 && res.statusCode < 300) {
        cache.delete(key); // re-insert to refresh eviction order
        cache.set(key, { status: res.statusCode, body: JSON.stringify(payload), cachedAt: Date.now() });
        if (cache.size > CACHE_MAX_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
      }
      return origJson(payload);
    };
    await handler(req, res);
  };
};

// ---------------------------------------------------------------------------
// A3: business-day settings for date-window endpoints. Missing settings row
// → undefined → service falls back to server-local calendar days.
// ---------------------------------------------------------------------------
const businessDaySettings = async () => {
  const settings = await db.settings.findFirst();
  return settings
    ? { autoStartTime: settings.autoStartTime, businessDayEndHour: settings.businessDayEndHour }
    : undefined;
};

// GET /api/analytics/product-performance - Get detailed product performance metrics
analyticsRouter.get('/product-performance', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Validate and parse query parameters
    const params = validateAnalyticsParams(req.query);

    // Execute aggregation query
    const results = await aggregateProductPerformance(params, await businessDaySettings());

    // Format response
    res.json(results);
  } catch (error) {
    if ((error as any)?.status === 400) {
      res.status(400).json({ error: (error as Error).message });
      return;
    }
    logError(error instanceof Error ? error : 'Error fetching product performance', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors.analytics.productPerformance.fetchFailed') });
  }
}));

// GET /api/analytics/top-performers - Maintains backward compatibility with existing functionality
analyticsRouter.get('/top-performers', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Validate and parse query parameters
    const params = validateAnalyticsParams(req.query);
    
    // Execute aggregation query with default limit of 5 for backward compatibility
    const results = await aggregateProductPerformance({
      ...params,
      limit: params.limit || 5,
      includeAllProducts: false
    }, await businessDaySettings());
    
    // Format response to maintain backward compatibility
    res.json(results);
  } catch (error) {
    if ((error as any)?.status === 400) {
      res.status(400).json({ error: (error as Error).message });
      return;
    }
    logError(error instanceof Error ? error : 'Error fetching top performers', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors.analytics.topPerformers.fetchFailed') });
  }
}));

// ============================================================================
// HOURLY SALES ENDPOINTS
// ============================================================================

// GET /api/analytics/hourly-sales - Get hourly sales for a specific business day
analyticsRouter.get('/hourly-sales', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { date } = req.query;
    
    if (!date || typeof date !== 'string') {
      res.status(400).json({ error: t('errors.analytics.hourlySales.dateRequired') });
      return;
    }
    
    // Validate date format (YYYY-MM-DD)
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(date)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }
    
    // Get settings for business day configuration
    const settings = await db.settings.findFirst();
    
    if (!settings) {
      res.status(500).json({ error: t('errors.settings.notFound') });
      return;
    }
    
    const result = await aggregateHourlySales(date, {
      autoStartTime: settings.autoStartTime,
      businessDayEndHour: settings.businessDayEndHour,
    });
    
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching hourly sales', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors.analytics.hourlySales.fetchFailed') });
  }
}));

// GET /api/analytics/compare - Compare hourly sales between two days
analyticsRouter.get('/compare', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { date1, date2 } = req.query;
    
    if (!date1 || !date2 || typeof date1 !== 'string' || typeof date2 !== 'string') {
      res.status(400).json({ error: t('errors.analytics.compare.datesRequired') });
      return;
    }
    
    // Validate date format (YYYY-MM-DD)
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(date1) || !dateRegex.test(date2)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }
    
    // Get settings for business day configuration
    const settings = await db.settings.findFirst();
    
    if (!settings) {
      res.status(500).json({ error: t('errors.settings.notFound') });
      return;
    }
    
    const result = await compareHourlySales(date1, date2, {
      autoStartTime: settings.autoStartTime,
      businessDayEndHour: settings.businessDayEndHour,
    });
    
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error comparing hourly sales', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors.analytics.compare.fetchFailed') });
  }
}));

// ============================================================================
// PROFIT ANALYTICS ENDPOINTS
// ============================================================================

// GET /api/analytics/profit-summary - Get profit KPIs for a date range
analyticsRouter.get('/profit-summary', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate || typeof startDate !== 'string' || typeof endDate !== 'string') {
      res.status(400).json({ error: 'startDate and endDate query parameters are required (YYYY-MM-DD)' });
      return;
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }

    if (new Date(startDate) > new Date(endDate)) {
      res.status(400).json({ error: 'startDate must be before or equal to endDate' });
      return;
    }

    const result = await getProfitSummary(startDate, endDate, await businessDaySettings());
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching profit summary', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:analytics.failedToFetchProfitSummary') });
  }
}));

// GET /api/analytics/profit-comparison - Compare current vs previous period
analyticsRouter.get('/profit-comparison', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate || typeof startDate !== 'string' || typeof endDate !== 'string') {
      res.status(400).json({ error: 'startDate and endDate query parameters are required (YYYY-MM-DD)' });
      return;
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }

    if (new Date(startDate) > new Date(endDate)) {
      res.status(400).json({ error: 'startDate must be before or equal to endDate' });
      return;
    }

    const result = await getProfitComparison(startDate, endDate, await businessDaySettings());
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching profit comparison', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:analytics.failedToFetchProfitComparison') });
  }
}));

// GET /api/analytics/margin-by-category - Margin breakdown by category
analyticsRouter.get('/margin-by-category', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate || typeof startDate !== 'string' || typeof endDate !== 'string') {
      res.status(400).json({ error: 'startDate and endDate query parameters are required (YYYY-MM-DD)' });
      return;
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }

    if (new Date(startDate) > new Date(endDate)) {
      res.status(400).json({ error: 'startDate must be before or equal to endDate' });
      return;
    }

    const result = await getMarginByCategory(startDate, endDate, await businessDaySettings());
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching margin by category', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:analytics.failedToFetchMarginByCategory') });
  }
}));

// GET /api/analytics/margin-by-product - Margin breakdown by product
analyticsRouter.get('/margin-by-product', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { startDate, endDate, limit } = req.query;

    if (!startDate || !endDate || typeof startDate !== 'string' || typeof endDate !== 'string') {
      res.status(400).json({ error: 'startDate and endDate query parameters are required (YYYY-MM-DD)' });
      return;
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }

    if (new Date(startDate) > new Date(endDate)) {
      res.status(400).json({ error: 'startDate must be before or equal to endDate' });
      return;
    }

    const parsedLimit = limit ? parseInt(limit as string, 10) : undefined;
    const result = await getMarginByProduct(startDate, endDate, parsedLimit, await businessDaySettings());
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching margin by product', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:analytics.failedToFetchMarginByProduct') });
  }
}));

// GET /api/analytics/margin-trend - Daily margin trend over time
analyticsRouter.get('/margin-trend', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate || typeof startDate !== 'string' || typeof endDate !== 'string') {
      res.status(400).json({ error: 'startDate and endDate query parameters are required (YYYY-MM-DD)' });
      return;
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }

    if (new Date(startDate) > new Date(endDate)) {
      res.status(400).json({ error: 'startDate must be before or equal to endDate' });
      return;
    }

    const result = await getMarginTrend(startDate, endDate, await businessDaySettings());
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching margin trend', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:analytics.failedToFetchMarginTrend') });
  }
}));

// GET /api/analytics/profit-dashboard - Complete profit dashboard data
analyticsRouter.get('/profit-dashboard', authenticateToken, requireAdmin, withAnalyticsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate || typeof startDate !== 'string' || typeof endDate !== 'string') {
      res.status(400).json({ error: 'startDate and endDate query parameters are required (YYYY-MM-DD)' });
      return;
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }

    if (new Date(startDate) > new Date(endDate)) {
      res.status(400).json({ error: 'startDate must be before or equal to endDate' });
      return;
    }

    const result = await getProfitDashboard(startDate, endDate, await businessDaySettings());
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching profit dashboard', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:analytics.failedToFetchProfitDashboard') });
  }
}));
