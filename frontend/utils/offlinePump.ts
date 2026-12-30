// Replay pump for queued offline sales (contract §7).
// Serialized, single-flight; oldest first; posts each stored payload UNCHANGED
// to the existing process-payment endpoint (same idempotency key, so the
// backend's replay logic covers lost responses incl. P2002/expired-key).
// Triggers: 'online' event, app focus, and a 60s timer (the run is a cheap
// no-op when the queue is empty). 2xx → synced+pruned · 401/403 → stop, queue
// preserved, re-login prompt · other 4xx → dead-letter 'failed' · network/5xx
// → leave pending, next trigger retries with the SAME key.
import { apiUrl, getAuthHeaders, API_TIMEOUT_MS } from '../services/apiBase';
import { loadPersistedState } from './persistState';
import { notifyQueueChanged } from './offlineStore';
import { getPendingSales, markSaleFailed, markSaleSynced, alignOfflineStore } from './offlineStore';
import i18n from '../src/i18n';

export type OfflineNotifier = (message: string, kind?: 'success' | 'error' | 'info' | 'warning', duration?: number) => void;

// Wired once from App (ToastContext.addToast) — the pump lives outside React.
let notifier: OfflineNotifier | null = null;
export const setOfflinePumpNotifier = (fn: OfflineNotifier | null): void => { notifier = fn; };

const notify = (key: string, kind: 'success' | 'error' | 'info' | 'warning', vars?: Record<string, unknown>): void => {
  if (notifier) notifier(i18n.t(`pos:offline.${key}`, vars), kind, 7000);
};

let running = false;   // single-flight lock
let started = false;   // event-wiring guard

// Returns the number of sales synced in this run (0 when empty / skipped).
export const runOfflinePump = async (): Promise<number> => {
  if (running) return 0; // double trigger (online event + timer) → one run
  running = true;
  let synced = 0;
  try {
    const slug = loadPersistedState().tenantSlug;
    await alignOfflineStore(slug);
    const pending = await getPendingSales(slug);
    for (const sale of pending) {
      let resp: Response;
      // Same timeout discipline as apiBase: a hung request must not hold the
      // module-level single-flight lock forever — every later trigger would
      // return 0 until a page reload (audit 055).
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
      try {
        resp = await fetch(apiUrl('/api/transactions/process-payment'), {
          method: 'POST',
          headers: getAuthHeaders(),
          credentials: 'include',
          body: JSON.stringify(sale.payload),
          signal: controller.signal,
        });
      } catch {
        // Network error or timeout: backoff — the next trigger retries with
        // the SAME key (abort lands here, so the sale stays pending).
        break;
      } finally {
        clearTimeout(timeoutId);
      }
      if (resp.ok) {
        const result = await resp.json().catch(() => ({} as { id?: number }));
        await markSaleSynced(sale.idempotencyKey, result?.id);
        synced += 1;
        continue;
      }
      if (resp.status === 401 || resp.status === 403) {
        // Token/CSRF no longer valid: stop the pump, keep the queue. Re-login
        // refreshes both; the next trigger resumes with the same keys.
        notify('reloginRequired', 'error');
        break;
      }
      if (resp.status === 409) {
        // Order-session optimistic-lock conflict — transient by nature:
        // keep pending and let the next trigger retry with the same key
        // instead of dead-lettering a real sale (audit 055).
        break;
      }
      if (resp.status >= 500) break; // server trouble: keep pending
      // Other 4xx = state conflict (e.g. INSUFFICIENT_STOCK): dead-letter,
      // never auto-retried; shows in the reconciliation panel.
      const err = await resp.json().catch(() => ({} as { error?: string }));
      await markSaleFailed(sale.idempotencyKey, err?.error ?? `HTTP ${resp.status}`);
      notifyQueueChanged();
    }
  } finally {
    running = false;
  }
  if (synced > 0) {
    notify('syncedToast', 'success', { count: synced });
    notifyQueueChanged();
  }
  return synced;
};

export const startOfflinePump = (): void => {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => { void runOfflinePump(); });
  window.addEventListener('focus', () => { void runOfflinePump(); });
  // 60s backoff timer while a queue exists.
  window.setInterval(() => { void runOfflinePump(); }, 60_000);
};
