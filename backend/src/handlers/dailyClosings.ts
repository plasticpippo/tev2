import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { db } from '../db';
import type { DailyClosing } from '../types';
import { calculateDailyClosingSummary } from '../services/dailyClosingService';
import { logError } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { resolveUserIdByPublicId } from '../services/userLookup';

export const dailyClosingsRouter = express.Router();

// ---------------------------------------------------------------------------
// GET response cache — same 30s TTL pattern as handlers/analytics.ts (same
// ANALYTICS_CACHE_TTL env, same key composition incl. tenant+role+user+query,
// same X-Cache header) so both dashboards behave identically. Auth middleware
// always runs before a cached response is served.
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

const withClosingsCache = (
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

// GET /api/daily-closings - Get all daily closings (with optional filters)
dailyClosingsRouter.get('/', authenticateToken, withClosingsCache(async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { userId, dateFrom, dateTo } = req.query;

    // bug 028: garbage dates reached new Date() → Invalid Date → Prisma 500.
    // Same trust-boundary validation as consumptionReports.ts (bug 019):
    // strict YYYY-MM-DD (or a full ISO timestamp), same 400 shape.
    const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
    const isBadDate = (v: unknown) => {
      if (typeof v !== 'string') return true;
      // '2026/12/21' etc. parse in V8 but are neither accepted shape → reject
      if (!DATE_ONLY.test(v) && !/^\d{4}-\d{2}-\d{2}T/.test(v)) return true;
      return Number.isNaN(new Date(v).getTime());
    };
    if ((dateFrom && isBadDate(dateFrom)) || (dateTo && isBadDate(dateTo))) {
      res.status(400).json({ error: t('errors:analytics.invalidDateFormat') });
      return;
    }

    // Optional days window: integer 1-90 (default when absent: no extra
    // filter, i.e. current behavior). Garbage → 400 (query trust boundary).
    let daysCutoff: Date | undefined;
    if (req.query.days !== undefined) {
      const n = Number(req.query.days);
      if (!Number.isInteger(n) || n < 1 || n > 90) {
        res.status(400).json({ error: t('errors:dailyClosings.invalidDays') });
        return;
      }
      daysCutoff = new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    }

    // bug 025: date-only strings parsed as UTC midnight made 'Oggi' an
    // impossible window — date-only bounds expand to LOCAL start/end of that
    // day (same convention as the cutoff math below); full ISO timestamps
    // pass through unchanged.
    const toDate = (v: string, endOfDay: boolean) => {
      const d = new Date(v);
      if (DATE_ONLY.test(v)) {
        if (endOfDay) d.setHours(23, 59, 59, 999);
        else d.setHours(0, 0, 0, 0);
      }
      return d;
    };

    // Build filter object
    const filter: any = {};
    if (userId) {
      filter.userId = Number(userId);
    }
    if (dateFrom || dateTo || daysCutoff) {
      filter.closedAt = {};
      if (dateFrom) {
        filter.closedAt.gte = toDate(dateFrom as string, false);
      }
      if (dateTo) {
        filter.closedAt.lte = toDate(dateTo as string, true);
      }
      // days and an explicit dateFrom combine: the later bound wins
      if (daysCutoff && (!filter.closedAt.gte || filter.closedAt.gte < daysCutoff)) {
        filter.closedAt.gte = daysCutoff;
      }
    }

    // Get daily closings without including user data to avoid potential sensitive data exposure
    const dailyClosings = await db.dailyClosing.findMany({
      where: filter,
      // Remove user inclusion to prevent potential sensitive data exposure
      orderBy: {
        closedAt: 'desc'
      }
    });

    // One batched lookup for all referenced users (kills the per-row N+1)
    const userIds = [...new Set(dailyClosings.map((closing: any) => closing.userId))];
    const users = userIds.length
      ? await db.user.findMany({
          where: { id: { in: userIds } },
          select: {
            id: true,
            name: true
          }
        })
      : [];
    const userNames = new Map(users.map(u => [u.id, u.name]));

    const result: DailyClosing[] = dailyClosings.map((closing: any) => ({
      id: closing.id,
      createdAt: closing.createdAt.toISOString(),
      closedAt: closing.closedAt.toISOString(),
      summary: closing.summary as any,
      userId: closing.userId,
      userName: userNames.get(closing.userId) || t('common:unknownUser')
    }));

    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching daily closings', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:dailyClosings.fetchFailed') });
  }
}));

// GET /api/daily-closings/:id - Get a specific daily closing
dailyClosingsRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    const dailyClosing = await db.dailyClosing.findUnique({
      where: { id: Number(id) }
    });

    if (!dailyClosing) {
      res.status(404).json({ error: t('errors:dailyClosings.notFound') });
      return;
    }

    // Fetch only the safe user data we need
    const user = await db.user.findUnique({
      where: { id: dailyClosing.userId },
      select: {
        id: true,
        name: true
      }
    });

    const result: DailyClosing = {
      id: dailyClosing.id,
      createdAt: dailyClosing.createdAt.toISOString(),
      closedAt: dailyClosing.closedAt.toISOString(),
      summary: dailyClosing.summary as any,
      userId: dailyClosing.userId,
      userName: user?.name || t('common:unknownUser')
    };

    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching daily closing', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:dailyClosings.fetchOneFailed') });
  }
});

// POST /api/daily-closings - Create a new daily closing
dailyClosingsRouter.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { closedAt, userId } = req.body;

    // Validate required fields
    if (!closedAt || !userId) {
      res.status(400).json({ error: t('errors:dailyClosings.missingRequiredFields') });
      return;
    }

    // userId arrives as the user's publicId; resolve to the Int id persisted
    // internally (400 on malformed/unknown — body-carried trust boundary).
    const resolvedUserId = await resolveUserIdByPublicId(userId);
    if (!resolvedUserId) {
      res.status(400).json({ error: t('errors:dailyClosings.missingRequiredFields') });
      return;
    }

    // Get current settings to determine the business day start
    const settings = await db.settings.findFirst();
    if (!settings) {
      res.status(500).json({ error: t('errors:settings.notFound') });
      return;
    }

    // Create settings object to match the expected interface
    const settingsObj = {
      tax: {
        mode: settings.taxMode as 'inclusive' | 'exclusive' | 'none'
      },
      businessDay: {
        autoStartTime: settings.autoStartTime,
        lastManualClose: settings.lastManualClose?.toISOString() || null
      }
    };

    // Calculate the start of the current business day
    const now = new Date(closedAt);
    const [hours, minutes] = settingsObj.businessDay.autoStartTime.split(':').map(Number);
    const todayAtCutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
    
    let businessDayStart: Date;
    if (now >= todayAtCutoff) {
      // If we are past today's cutoff time, the business day started today.
      businessDayStart = todayAtCutoff;
    } else {
      // If we are before today's cutoff, the business day started yesterday.
      const yesterdayAtCutoff = new Date(todayAtCutoff);
      yesterdayAtCutoff.setDate(yesterdayAtCutoff.getDate() - 1);
      businessDayStart = yesterdayAtCutoff;
    }

    // Guard reads, summary computation and both writes run INSIDE one
    // transaction (audit 14): on the root client the idempotency guard could
    // race a concurrent close past itself and double-close the same day.
    // Conflict returns roll back cleanly (nothing was written yet).
    const outcome = await db.$transaction(async (tx) => {
      // Idempotency guard: reject a second closing for the same business day.
      // Scope is the cutoff-based business day (ignoring the lastManualClose
      // marker, which is the previous close itself): any closing already
      // recorded at/after this business day's start means the day is closed.
      const existingClosing = await tx.dailyClosing.findFirst({
        where: { closedAt: { gte: businessDayStart } },
        select: { id: true, closedAt: true }
      });
      if (existingClosing) {
        return { conflict: 'exists' as const, existingClosing };
      }

      // Latest closing strictly before this business day: bounds the sweep
      // start (bug 027) and identifies the previous close for the empty-window
      // rejection (bug 026). The guard above only looks at/after the day start.
      const previousClosing = await tx.dailyClosing.findFirst({
        where: { closedAt: { lt: businessDayStart } },
        orderBy: { closedAt: 'desc' },
        select: { id: true, closedAt: true }
      });

      // bug 027: sweep from the EARLIEST unclosed boundary, not the later of
      // the two — when days were missed the cutoff start is more recent than
      // the last close, and taking the MAX skipped that un-closed gap (real
      // transactions) from every closing forever.
      let sweepStart = businessDayStart;
      if (settingsObj.businessDay.lastManualClose) {
        const lastManualCloseDate = new Date(settingsObj.businessDay.lastManualClose);
        if (lastManualCloseDate < sweepStart) sweepStart = lastManualCloseDate;
      }
      if (previousClosing && previousClosing.closedAt < sweepStart) {
        sweepStart = previousClosing.closedAt;
      }

      // Calculate the summary for transactions since the earliest unclosed boundary
      const summary = await calculateDailyClosingSummary(sweepStart, new Date(closedAt), tx);

      // bug 026: a follow-up close with zero transactions since the last close
      // would only record an empty closing — reject it. A first-ever close (no
      // previous closing) must still succeed even when empty.
      if (previousClosing && summary.transactions === 0) {
        return { conflict: 'nothingToClose' as const, previousClosing };
      }

      // Create the closing and stamp the settings marker in the SAME
      // transaction: if the process dies between the two writes, a recorded
      // closing without the lastManualClose marker would make the next close
      // double-count the same transactions.
      const created = await tx.dailyClosing.create({
        data: {
          tenantId: getTenantContext(),
          closedAt: new Date(closedAt),
          summary: summary as any, // Type assertion to handle JSON serialization
          userId: resolvedUserId
        }
      });

      // Mark the business-day boundary at the close timestamp so the next
      // closing starts counting after this one (same write the scheduler does).
      // Guarded so a close posted with an older timestamp can't move the
      // boundary backwards and re-open an already-counted period. Tenant-scoped
      // (one settings row per tenant) so the marker never crosses tenants.
      await tx.settings.updateMany({
        where: {
          tenantId: getTenantContext(),
          OR: [
            { lastManualClose: null },
            { lastManualClose: { lt: new Date(closedAt) } }
          ]
        },
        data: {
          lastManualClose: new Date(closedAt)
        }
      });

      return { conflict: null as null, created };
    });

    if (outcome.conflict === 'exists') {
      res.status(409).json({
        error: t('errors:dailyClosings.alreadyExists'),
        existingId: outcome.existingClosing.id,
        existingClosedAt: outcome.existingClosing.closedAt.toISOString()
      });
      return;
    }

    if (outcome.conflict === 'nothingToClose') {
      res.status(409).json({
        error: t('errors:dailyClosings.alreadyExists'),
        existingClosedAt: outcome.previousClosing.closedAt.toISOString(),
        reason: 'nothingToClose'
      });
      return;
    }

    const dailyClosing = outcome.created;

    // Fetch only the safe user data we need
    const user = await db.user.findUnique({
      where: { id: dailyClosing.userId },
      select: {
        id: true,
        name: true
      }
    });

    const result: DailyClosing = {
      id: dailyClosing.id,
      createdAt: dailyClosing.createdAt.toISOString(),
      closedAt: dailyClosing.closedAt.toISOString(),
      summary: dailyClosing.summary as any,
      userId: dailyClosing.userId,
      userName: user?.name || t('common:unknownUser')
    };

    res.status(201).json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error creating daily closing', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:dailyClosings.createFailed') });
  }
});

export default dailyClosingsRouter;
