/**
 * Expiry warning sweeper — control-plane cross-tenant reads, same pattern as
 * platformService (allowlisted in semgrep/tenancy.yml). Emails a tenant's
 * owner T-7/3/1 days (EXPIRY_WARNING_DAYS) before their accessUntil freezes
 * the tenant, and writes a PlatformAuditLog row per sent warning. The freeze
 * itself stays silent (masked 404 in middleware/tenant.ts) — only warnings.
 */
import { prisma } from '../prisma';
import { sendEmail } from './emailService';
import { recordAudit } from './platformService';
import { isTenantBlocked } from './tenantService';
import { logInfo, logWarn } from '../utils/logger';
import i18n, { fallbackLanguage } from '../i18n';

const DAY_MS = 86_400_000;

/**
 * Env-tunable warning schedule, read once at module load like the
 * rate-limiter thresholds: "7,3,1" default; garbage/missing entries fall
 * back safely (non-integers, zeros and negatives are dropped, duplicates
 * deduped). Stored descending so "next" warning = first match.
 */
export const parseWarningDays = (raw: string | undefined): number[] =>
  [...new Set(
    (raw ?? '7,3,1')
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0),
  )].sort((a, b) => b - a);

export const EXPIRY_WARNING_DAYS = parseWarningDays(process.env.EXPIRY_WARNING_DAYS);

/**
 * One sweep over all tenants. now is injectable for tests.
 * Day math is a plain ms-diff: both sides are UTC instants (Date), so the
 * result is timezone-independent — no locale/day-boundary pitfalls.
 */
export const runExpiryWarningSweep = async (now: Date = new Date()): Promise<void> => {
  const model = (prisma as unknown as Record<string, { findMany?: Function }>).tenant;
  if (!model?.findMany) return; // pre-migration client: nothing to sweep

  const tenants: Array<{ id: number; slug: string; name: string; status: string; accessUntil: Date | null }> =
    await (model as { findMany: Function }).findMany({ orderBy: { id: 'asc' } });

  for (const tenant of tenants) {
    // Blocked = DISABLED or already expired (isTenantBlocked logic); null
    // accessUntil = no window → never warns.
    if (isTenantBlocked(tenant, now) || !tenant.accessUntil) continue;
    const daysLeft = Math.ceil((tenant.accessUntil.getTime() - now.getTime()) / DAY_MS);
    if (daysLeft <= 0 || !EXPIRY_WARNING_DAYS.includes(daysLeft)) continue;

    const admins: Array<{ email: string | null }> = await prisma.user.findMany({
      where: { tenantId: tenant.id, role: { in: ['ADMIN', 'Admin'] } },
      select: { email: true },
    });
    const to = admins.find((u) => !!u.email)?.email;
    if (!to) {
      logWarn(`[expiryNotifier] tenant ${tenant.slug}: access expires in ${daysLeft}d but the owner has no email on file — no warning sent`);
      continue;
    }

    // Boot sweeps re-fire after restarts — skip if this tenant was already
    // warned within the last 24h (the audit row is the durable record).
    const recentWarning = await prisma.platformAuditLog.findFirst({
      where: {
        action: 'EXPIRY_WARNING_SENT',
        tenantId: tenant.id,
        createdAt: { gte: new Date(now.getTime() - DAY_MS) },
      },
    });
    if (recentWarning) continue;

    // ponytail: fire-and-forget like the password-reset email — a failed send
    // is logged by emailService, not retried/queued; tomorrow's sweep refires.
    void sendEmail({
      to,
      subject: i18n.t('email:expiryWarning.subject', { lng: fallbackLanguage, tenantName: tenant.name, days: daysLeft }),
      text: i18n.t('email:expiryWarning.body', { lng: fallbackLanguage, tenantName: tenant.name, days: daysLeft }),
    });
    await recordAudit({
      action: 'EXPIRY_WARNING_SENT',
      tenantId: tenant.id,
      tenantName: tenant.name,
      detail: String(daysLeft),
    });
  }
};

let sweepTimer: NodeJS.Timeout | null = null;
let bootTimer: NodeJS.Timeout | null = null;
let isRunning = false;

const safeSweep = async (): Promise<void> => {
  if (isRunning) return; // a slow SMTP sweep overlapping the next tick is skipped, not queued
  isRunning = true;
  try {
    await runExpiryWarningSweep();
  } catch (err) {
    logWarn(`[expiryNotifier] sweep failed: ${err instanceof Error ? err.message : err}`);
  } finally {
    isRunning = false;
  }
};

/** Daily interval + one sweep ~5min after boot so restarts never skip a day. */
export const startExpiryWarningSweeper = (): void => {
  if (sweepTimer) return; // idempotent boot guard
  logInfo('[expiryNotifier] sweeper started (daily + one sweep 5min after boot)');
  bootTimer = setTimeout(() => { void safeSweep(); }, 5 * 60_000);
  sweepTimer = setInterval(() => { void safeSweep(); }, 24 * 60 * 60_000);
};

export const stopExpiryWarningSweeper = (): void => {
  if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
};
