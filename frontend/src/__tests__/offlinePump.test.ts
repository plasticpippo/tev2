import { describe, it, expect, beforeEach, vi } from 'vitest';

// CONTRACT-offline-mode §7 / design §5 — replay pump: single-flight, 2xx
// sync+prune, 401/403 stop with queue preserved, 4xx dead-letter, network
// error keeps pending and retries with the SAME key. IndexedDB layer mocked
// (real behaviour in offlineStore.test.ts); fetch mocked per test.
vi.mock('../../utils/offlineStore', () => ({
  alignOfflineStore: vi.fn(async () => undefined),
  getPendingSales: vi.fn(async () => []),
  markSaleSynced: vi.fn(async () => undefined),
  markSaleFailed: vi.fn(async () => undefined),
  notifyQueueChanged: vi.fn(),
}));

import { runOfflinePump } from '../../utils/offlinePump';
import { API_TIMEOUT_MS } from '../../services/apiBase';
import {
  getPendingSales,
  markSaleSynced,
  markSaleFailed,
  alignOfflineStore,
  notifyQueueChanged,
} from '../../utils/offlineStore';
import { PERSISTED_STATE_KEY } from '../../utils/persistState';
import type { QueuedSale } from '../../utils/offlineStore';

const makeSale = (key: string, payload: Record<string, unknown> = { idempotencyKey: key }): QueuedSale => ({
  idempotencyKey: key,
  tenantSlug: 'demo',
  createdAt: Date.now(),
  payload,
  status: 'pending',
});

const envelope = {
  v: 2,
  currentUser: null,
  authToken: `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.s`,
  assignedTillId: 1,
  assignedTillName: 'Bar 1',
  fullscreenPreference: false,
  recentCustomerIds: [],
  tenantSlug: 'demo',
  tenantName: 'Demo',
  tenantAccessUntil: null,
  deviceId: 'aaaaaaaa-1111-4aaa-8aaa-111111111111',
};

const jsonResponse = (status: number, body: Record<string, unknown>) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const lastBody = (call: number): string => {
  const args = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[call] as unknown[];
  return args[1] ? (args[1] as RequestInit).body as string : '';
};

describe('offline replay pump', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope));
    vi.clearAllMocks();
    vi.mocked(getPendingSales).mockResolvedValue([]);
    global.fetch = vi.fn(async () => jsonResponse(200, { id: 1 })) as unknown as typeof fetch;
  });

  it('posts the stored payload UNCHANGED and prunes after the 2xx ack', async () => {
    const sale = makeSale('k1', { items: [], idempotencyKey: 'k1', tip: 0 });
    vi.mocked(getPendingSales).mockResolvedValue([sale]);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(200, { id: 42 }));

    expect(await runOfflinePump()).toBe(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(String((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0])).toContain('/api/transactions/process-payment');
    expect(JSON.parse(lastBody(0))).toEqual({ items: [], idempotencyKey: 'k1', tip: 0 });
    expect(markSaleSynced).toHaveBeenCalledWith('k1', 42);
    expect(markSaleFailed).not.toHaveBeenCalled();
    expect(notifyQueueChanged).toHaveBeenCalled();
  });

  it('single-flight: a second trigger while running is a no-op', async () => {
    vi.mocked(getPendingSales).mockResolvedValue([makeSale('k1')]);
    let release!: (v: unknown) => void;
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(() =>
      new Promise(resolve => { release = resolve; }));

    const first = runOfflinePump();
    const second = runOfflinePump(); // fires while the first run is in flight
    // Let the first run reach its (pending) fetch before releasing it.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await second).toBe(0); // skipped by the lock
    release(jsonResponse(200, { id: 7 }));
    expect(await first).toBe(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('401 stops the pump with the queue preserved (no sync/fail marks)', async () => {
    vi.mocked(getPendingSales).mockResolvedValue([makeSale('k1')]);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(401, { error: 'unauthorized' }));

    expect(await runOfflinePump()).toBe(0);
    expect(markSaleSynced).not.toHaveBeenCalled();
    expect(markSaleFailed).not.toHaveBeenCalled();
    expect(getPendingSales).toHaveBeenCalled(); // queue untouched
  });

  it('403 (CSRF) pauses the pump the same way', async () => {
    vi.mocked(getPendingSales).mockResolvedValue([makeSale('k1')]);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(403, { error: 'CSRF' }));

    expect(await runOfflinePump()).toBe(0);
    expect(markSaleSynced).not.toHaveBeenCalled();
    expect(markSaleFailed).not.toHaveBeenCalled();
  });

  it('4xx conflict dead-letters the record and continues with the next', async () => {
    vi.mocked(getPendingSales).mockResolvedValue([makeSale('bad'), makeSale('good')]);
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(jsonResponse(400, { error: 'INSUFFICIENT_STOCK' }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 9 }));

    expect(await runOfflinePump()).toBe(1);
    expect(markSaleFailed).toHaveBeenCalledWith('bad', 'INSUFFICIENT_STOCK');
    expect(markSaleSynced).toHaveBeenCalledWith('good', 9);
  });

  it('5xx keeps the record pending (no marks, retried later)', async () => {
    vi.mocked(getPendingSales).mockResolvedValue([makeSale('k1')]);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(503, {}));

    expect(await runOfflinePump()).toBe(0);
    expect(markSaleSynced).not.toHaveBeenCalled();
    expect(markSaleFailed).not.toHaveBeenCalled();
  });

  it('409 (order-session optimistic-lock conflict) stays pending, not dead-lettered', async () => {
    vi.mocked(getPendingSales).mockResolvedValue([makeSale('k1')]);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(409, { error: 'CONFLICT' }));

    expect(await runOfflinePump()).toBe(0);
    expect(markSaleSynced).not.toHaveBeenCalled();
    expect(markSaleFailed).not.toHaveBeenCalled(); // transient: retried with the same key
  });

  it('a hung fetch aborts after the API timeout and releases the single-flight lock', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(getPendingSales).mockResolvedValue([makeSale('k1')]);
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce((_url, init) =>
        new Promise((_resolve, reject) => {
          (init as RequestInit).signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')));
        }));

      const hung = runOfflinePump();
      await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS); // timeout fires → abort → break (sale stays pending)
      expect(await hung).toBe(0);
      expect(markSaleFailed).not.toHaveBeenCalled();

      // Lock released: the next trigger runs (this fetch succeeds).
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(200, { id: 3 }));
      expect(await runOfflinePump()).toBe(1);
      expect(markSaleSynced).toHaveBeenCalledWith('k1', 3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('network error: stays pending; the retry posts the SAME key/payload', async () => {
    const sale = makeSale('k1', { items: [], idempotencyKey: 'k1' });
    vi.mocked(getPendingSales).mockResolvedValue([sale]);

    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await runOfflinePump()).toBe(0);
    expect(markSaleFailed).not.toHaveBeenCalled();

    // Next trigger (online event / timer): same record, same key.
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(200, { id: 5 }));
    expect(await runOfflinePump()).toBe(1);
    expect(JSON.parse(lastBody(0))).toEqual(JSON.parse(lastBody(1)));
    expect(markSaleSynced).toHaveBeenCalledWith('k1', 5);
  });

  it('aligns the store with the active tenant at the start of every run', async () => {
    await runOfflinePump();
    expect(alignOfflineStore).toHaveBeenCalledWith('demo');
  });

  it('empty queue: cheap no-op (no fetch)', async () => {
    expect(await runOfflinePump()).toBe(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
