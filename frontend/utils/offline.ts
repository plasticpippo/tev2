// Offline sale gate + capture helpers (contract §6, §8, §3.3).
// A sale may be captured offline only when: session token usable (not expired
// and not expiring within the 30-min buffer), a catalog snapshot exists for
// the active tenant, is ≤24h old, and the pending buffer is below cap.
import { loadPersistedState } from './persistState';
import { isTokenUsable } from '../services/apiBase';
import {
  alignOfflineStore,
  countPendingSales,
  getOfflineCatalog,
  notifyQueueChanged,
  queueSale,
  CATALOG_MAX_AGE_MS,
  MAX_PENDING_SALES,
  type QueueResult,
} from './offlineStore';

export const isOffline = (): boolean => navigator.onLine === false;

export type OfflineGateReason = 'sessionExpired' | 'catalogMissing' | 'catalogTooOld' | 'bufferFull';

export interface OfflineGateResult { ok: boolean; reason?: OfflineGateReason }

// Checks the FULL gate for entering offline sale mode. i18n keys for the
// reasons live at pos:offline.<reason>.
export async function checkOfflineSaleGate(): Promise<OfflineGateResult> {
  const persisted = loadPersistedState();
  const token = persisted.authToken ?? persisted.currentUser?.token ?? null;
  if (!token || !isTokenUsable(token)) return { ok: false, reason: 'sessionExpired' };

  // Boot/tenant-switch mismatch: wipe foreign catalogs, quarantine foreign
  // queue records — never sell against, or replay into, another tenant.
  await alignOfflineStore(persisted.tenantSlug);

  const catalog = await getOfflineCatalog(persisted.tenantSlug);
  if (!catalog || catalog.tenantSlug !== persisted.tenantSlug) {
    return { ok: false, reason: 'catalogMissing' };
  }
  if (Date.now() - catalog.fetchedAt > CATALOG_MAX_AGE_MS) {
    return { ok: false, reason: 'catalogTooOld' };
  }
  if (await countPendingSales(persisted.tenantSlug) >= MAX_PENDING_SALES) {
    return { ok: false, reason: 'bufferFull' };
  }
  return { ok: true };
}

// Capture: store (payload, key) in IndexedDB BEFORE the cashier sees success.
// One idempotencyKey per sale — the caller passes the modal's stable key, so a
// re-tap reuses the queued record instead of minting a new one.
export async function captureOfflineSale(
  payload: Record<string, unknown>,
  idempotencyKey: string,
  tenantSlug: string | null
): Promise<QueueResult> {
  const result = await queueSale({
    idempotencyKey,
    tenantSlug,
    createdAt: Date.now(),
    payload,
    status: 'pending',
  });
  if (result.ok) notifyQueueChanged();
  return result;
}
