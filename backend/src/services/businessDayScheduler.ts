/**
 * Business Day Scheduler Service
 * 
 * Handles automatic business day closing based on configured business hours.
 * Supports overnight business days (e.g., 10 PM to 4 AM for hospitality venues).
 * 
 * Uses Europe/Rome timezone for scheduling.
 */

import cron, { ScheduledTask } from 'node-cron';
import { db } from '../db';
import { createDailyClosing } from './dailyClosingService';
import { getBusinessDayRange, parseTimeString } from '../utils/businessDay';
import { logInfo, logError } from '../utils/logger';
import { runAsTenant, getTenantContext } from './tenantContext';
import { listActiveTenants } from './tenantList';

// Scheduler state — per-tenant: the tick fans out across tenants, so a
// process-global would leak one tenant's close state into another's decision.
const lastCloseTimes = new Map<number, Date>();

// Terminal queue rows (completed/failed/sent) are never read again and
// otherwise grow forever — pruned on the tick below.
const QUEUE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

let scheduledJob: ScheduledTask | null = null;
let isClosingInProgress = false;

// Timezone for scheduling
const TIMEZONE = 'Europe/Rome';

/**
 * Initialize the business day scheduler
 * Should be called when the server starts
 */
export function initializeScheduler(): void {
  logInfo('Initializing business day scheduler...');
  
  // Schedule a check every minute
  scheduledJob = cron.schedule('* * * * *', async () => {
    // Workers run outside any request; fail-closed extension requires a tenant
    // context. TENANT-MERGE: iterate tenants from the Tenant table and call
    // runAsTenant per tenant instead of hardcoded 1.
    await checkAndPerformAutoClose();
  }, {
    timezone: TIMEZONE
  });
  
  logInfo('Business day scheduler initialized (checking every minute)');
}

/**
 * Stop the scheduler
 * Should be called during graceful shutdown
 */
export function stopScheduler(): void {
  if (scheduledJob) {
    scheduledJob.stop();
    scheduledJob = null;
    logInfo('Business day scheduler stopped');
  }
}

/**
 * Get the current status of the scheduler
 */
export function getSchedulerStatus(): {
  isRunning: boolean;
  isClosingInProgress: boolean;
  lastCloseTime: Date | null;
  autoCloseEnabled: boolean;
  businessDayEndHour: string;
  nextScheduledClose: Date | null;
} {
  // Calculate next scheduled close time
  let nextScheduledClose: Date | null = null;
  
  if (scheduledJob) {
    const now = new Date();
    const settings = getSettingsSync();
    
    if (settings && settings.autoCloseEnabled) {
      const { hours, minutes } = parseTimeString(settings.businessDayEndHour);
      
      // Create a date for today's scheduled close time
      nextScheduledClose = new Date(now);
      nextScheduledClose.setHours(hours, minutes, 0, 0);
      
      // If the time has already passed today, it's scheduled for tomorrow
      if (nextScheduledClose <= now) {
        nextScheduledClose.setDate(nextScheduledClose.getDate() + 1);
      }
    }
  }
  
  const settings = getSettingsSync();
  
  return {
    isRunning: scheduledJob !== null,
    isClosingInProgress,
    lastCloseTime: lastCloseTimes.get(getTenantContext()) ?? null,
    autoCloseEnabled: settings?.autoCloseEnabled ?? false,
    businessDayEndHour: settings?.businessDayEndHour ?? '06:00',
    nextScheduledClose
  };
}

// Cache for settings to avoid repeated database queries — keyed by tenant so
// concurrent tenant fan-outs never read each other's auto-close config.
const settingsCache = new Map<number, {
  autoCloseEnabled: boolean;
  businessDayEndHour: string;
  cachedAt: number;
}>();
const SETTINGS_CACHE_TTL = 60000; // 1 minute cache

/**
 * Get settings with caching (current tenant only; null before the first tick)
 */
function getSettingsSync(): { autoCloseEnabled: boolean; businessDayEndHour: string } | null {
  const cached = settingsCache.get(getTenantContext());
  if (!cached) return null;
  return { autoCloseEnabled: cached.autoCloseEnabled, businessDayEndHour: cached.businessDayEndHour };
}

/**
 * Get settings from database with caching (per tenant)
 */
async function getSettings(): Promise<{ 
  autoCloseEnabled: boolean; 
  businessDayEndHour: string;
} | null> {
  const tenantId = getTenantContext();
  const cached = settingsCache.get(tenantId);
  
  if (cached && (Date.now() - cached.cachedAt) < SETTINGS_CACHE_TTL) {
    return { autoCloseEnabled: cached.autoCloseEnabled, businessDayEndHour: cached.businessDayEndHour };
  }
  
  const settings = await db.settings.findFirst();
  
  if (settings) {
    const entry = {
      autoCloseEnabled: settings.autoCloseEnabled ?? false,
      businessDayEndHour: settings.businessDayEndHour ?? '06:00',
      cachedAt: Date.now(),
    };
    settingsCache.set(tenantId, entry);
    return entry;
  }
  
  return null;
}

/**
 * Clear the settings cache
 * Should be called when settings are updated
 */
export function clearSettingsCache(): void {
  settingsCache.clear();
  logInfo('Settings cache cleared');
}

/**
 * Check if auto-close should be performed and execute it.
 * TENANT-MERGE: fan-out point — the cron schedule stays Europe/Rome-fixed;
 * the per-tenant pass reads each tenant's own timezone from its row so
 * per-tenant close times work once the Tenant model lands (v1: all Europe/Rome).
 */
async function checkAndPerformAutoClose(): Promise<void> {
  // Prevent concurrent closing operations
  if (isClosingInProgress) {
    return;
  }

  try {
    const tenants = await listActiveTenants();

    for (const tenant of tenants) {
      await runAsTenant(tenant.id, () => checkAndPerformAutoCloseForTenant(tenant.timezone));
    }
  } catch (error) {
    logError(error instanceof Error ? error : 'Error in auto-close check');
  }
}

async function checkAndPerformAutoCloseForTenant(timezone: string): Promise<void> {
  try {
    // Retention sweep runs even when auto-close is disabled
    await pruneTerminalQueueRows();

    const settings = await getSettings();

    // If auto-close is disabled, nothing to do
    if (!settings || !settings.autoCloseEnabled) {
      return;
    }

    const now = new Date();
    const { hours, minutes } = parseTimeString(settings.businessDayEndHour);

    // Timezone comes from the tenant row; before the migration this is the
    // server timezone (Europe/Rome) for the single legacy tenant.
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const currentHours = parseInt(parts.find(p => p.type === 'hour')?.value ?? '0', 10);
    const currentMinutes = parseInt(parts.find(p => p.type === 'minute')?.value ?? '0', 10);

    // Fire once the close time has passed — an exact-minute match silently
    // loses the day whenever the tick lands late (restart, event-loop stall).
    if (currentHours * 60 + currentMinutes < hours * 60 + minutes) {
      return;
    }

    // Duplicate guard, derived from the DailyClosing table (restart-safe, per
    // tenant): the boundary is the START of the current business day (= today's
    // close time); any closing created at/after it already covers this window.
    const boundary = getBusinessDayRange(now, {
      autoStartTime: settings.businessDayEndHour,
      businessDayEndHour: settings.businessDayEndHour,
    }).start;
    const alreadyClosed = await db.dailyClosing.findFirst({
      where: { closedAt: { gte: boundary } },
      select: { id: true },
    });
    if (alreadyClosed) {
      return;
    }

    await performAutomaticClosing(settings.businessDayEndHour);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error in auto-close check');
  }
}

/**
 * Delete terminal queue rows past the retention window (audit item: the
 * completed/failed rows were never pruned and grow forever).
 */
async function pruneTerminalQueueRows(): Promise<void> {
  const cutoff = new Date(Date.now() - QUEUE_RETENTION_MS);

  const receipts = await db.receiptGenerationQueue.deleteMany({
    where: { status: { in: ['completed', 'failed'] }, updatedAt: { lt: cutoff } },
  });
  const invoices = await db.invoiceGenerationQueue.deleteMany({
    where: { status: { in: ['completed', 'failed'] }, updatedAt: { lt: cutoff } },
  });
  const emails = await db.emailQueue.deleteMany({
    where: { status: { in: ['sent', 'failed'] }, createdAt: { lt: cutoff } },
  });

  if (receipts.count + invoices.count + emails.count > 0) {
    logInfo(`Queue retention sweep pruned ${receipts.count} receipt / ${invoices.count} invoice / ${emails.count} email queue rows older than 90 days`);
  }
}

/**
 * Perform the automatic business day closing
 */
async function performAutomaticClosing(businessDayEndHour: string): Promise<void> {
  isClosingInProgress = true;
  
  try {
    logInfo('Starting automatic business day closing...'); 
    
    // Get the business day range that just ended
    const now = new Date();

    // Canonical window: the business day that just ended started 24h before
    // now's own boundary (the legacy autoStartTime heuristic is gone — the day
    // is bounded by businessDayEndHour on both ends, 24h apart).
    const businessDayStart = getBusinessDayRange(new Date(now.getTime() - 24 * 60 * 60 * 1000), {
      autoStartTime: businessDayEndHour,
      businessDayEndHour,
    }).start;
    
    // The end time is now
    const businessDayEnd = new Date(now);
    
    logInfo(`Closing business day from ${businessDayStart.toISOString()} to ${businessDayEnd.toISOString()}`);
    
    // Get or create a system user for automatic closings
    let systemUser = await db.user.findFirst({
      where: { username: 'system' }
    });
    
    if (!systemUser) {
      // Find any admin user to attribute the closing to
      const adminUser = await db.user.findFirst({
        where: { role: 'Admin' }
      });
      
      if (!adminUser) {
        logError('No admin user found for automatic closing');
        return;
      }
      
      systemUser = adminUser;
    }
    
    // Wrap the closing operations in a transaction to ensure atomicity
    const closingId = await db.$transaction(async (tx) => {
      const id = await createDailyClosing(
        businessDayEnd,
        systemUser.id,
        businessDayStart,
        tx
      );

      const now = new Date();
      await tx.settings.updateMany({
        where: { tenantId: getTenantContext() },
        data: {
          lastManualClose: now
        }
      });

      return id;
    });

    lastCloseTimes.set(getTenantContext(), new Date());

    logInfo(`Automatic business day closing completed. Closing ID: ${closingId}`);
    
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during automatic closing');
  } finally {
    isClosingInProgress = false;
  }
}

/**
 * Force an immediate business day close
 * Used for testing or manual intervention
 */
export async function forceBusinessDayClose(): Promise<number | null> {
  if (isClosingInProgress) {
    logInfo('Cannot force close - closing already in progress');
    return null;
  }
  
  const settings = await getSettings();
  
  if (!settings) {
    logError('No settings found for forced closing');
    return null;
  }
  
  await performAutomaticClosing(settings.businessDayEndHour);
  
  return lastCloseTimes.get(getTenantContext())?.getTime() ?? null;
}

export default {
  initializeScheduler,
  stopScheduler,
  getSchedulerStatus,
  clearSettingsCache,
  forceBusinessDayClose
};
