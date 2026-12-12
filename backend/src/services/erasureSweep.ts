/**
 * Retention sweep (W2): CLOUD_MODE-only daily scheduler that anonymizes
 * ARCHIVED tenants once their archivedAt passes TENANT_RETENTION_DAYS
 * (default 90). Same start pattern as the backup jobReaper
 * (handlers/backup.ts): module-level setInterval + .unref(), per-request env
 * reads so tests can toggle. Idempotent — see eraseTenantData.
 */
import { prisma } from '../prisma';
import { isCloudMode } from './tenantContext';
import { eraseTenantData } from './erasureService';
import { logError } from '../utils/logger';

export const DEFAULT_RETENTION_DAYS = 90;

/** Parse TENANT_RETENTION_DAYS; garbage/absent → 90 (documented default). */
export const parseRetentionDays = (raw: string | undefined): number => {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_RETENTION_DAYS;
};

/**
 * One sweep tick: every ARCHIVED tenant older than the window gets erased.
 * Exported for tests (and for an ops "run one tick now" after a whole-DB
 * restore — that re-erasure is the restore scrubber).
 */
export const runSweepTick = async (): Promise<number> => {
  const retentionDays = parseRetentionDays(process.env.TENANT_RETENTION_DAYS);
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
  const model = (prisma as unknown as {
    tenant?: { findMany(args: { where: Record<string, unknown>; select: Record<string, boolean> }): Promise<Array<{ id: number }>> };
  }).tenant;
  if (!model) return 0;
  const tenants = await model.findMany({
    where: { status: 'ARCHIVED', archivedAt: { lt: cutoff } },
    select: { id: true },
  });
  let erased = 0;
  for (const t of tenants) {
    try {
      if (await eraseTenantData(t.id, retentionDays)) erased++;
    } catch (err) {
      // One tenant's failure must not block the rest of the sweep.
      logError(`[erasureSweep] tenant ${t.id} failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  return erased;
};

const SWEEP_INTERVAL_MS =
  (Number.parseInt(process.env.TENANT_SWEEP_HOURS || '24', 10) || 24) * 60 * 60 * 1000;

const sweepTimer: NodeJS.Timeout | null = isCloudMode()
  ? setInterval(() => {
      void runSweepTick().catch((err) => {
        logError(`[erasureSweep] tick failed: ${err instanceof Error ? err.message : err}`);
      });
    }, SWEEP_INTERVAL_MS)
  : null;
// Don't let the sweep hold the event loop open (jest workers, scripts).
sweepTimer?.unref();

export function stopErasureSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer);
}
