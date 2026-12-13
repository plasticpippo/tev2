import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

// CONTRACT-offline-mode §6/§8/§5 — capture + gate. The IndexedDB layer is
// mocked (its real behaviour is covered by offlineStore.test.ts).
vi.mock('../../utils/offlineStore', () => ({
  alignOfflineStore: vi.fn(async () => undefined),
  countPendingSales: vi.fn(async () => 0),
  getOfflineCatalog: vi.fn(async () => null),
  notifyQueueChanged: vi.fn(),
  queueSale: vi.fn(async () => ({ ok: true })),
  MAX_PENDING_SALES: 200,
  CATALOG_MAX_AGE_MS: 24 * 60 * 60 * 1000,
}));

import { checkOfflineSaleGate, captureOfflineSale, isOffline } from '../../utils/offline';
import {
  getOfflineCatalog,
  countPendingSales,
  queueSale,
  notifyQueueChanged,
  alignOfflineStore,
} from '../../utils/offlineStore';
import { isTokenUsable } from '../../services/apiBase';
import { PERSISTED_STATE_KEY } from '../../utils/persistState';

// Real apiBase (isTokenUsable) reads the envelope from localStorage.
const makeToken = (expEpochMs: number): string =>
  `h.${btoa(JSON.stringify({ exp: Math.floor(expEpochMs / 1000) }))}.s`;

const envelope = (authToken: string | null) => ({
  v: 2,
  currentUser: null,
  authToken,
  assignedTillId: 1,
  assignedTillName: 'Bar 1',
  fullscreenPreference: false,
  recentCustomerIds: [],
  tenantSlug: 'demo',
  tenantName: 'Demo',
  tenantAccessUntil: null,
  deviceId: 'aaaaaaaa-1111-4aaa-8aaa-111111111111',
});

const freshCatalog = (fetchedAt = Date.now()) => ({
  tenantSlug: 'demo', fetchedAt, products: [], categories: [], taxRates: [], settings: null, tables: [],
});

// File-level hook: drop call history between tests everywhere (implementations
// from the vi.mock factory are kept).
beforeEach(() => {
  vi.clearAllMocks();
});

describe('offline sale gate', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(getOfflineCatalog).mockResolvedValue(null);
    vi.mocked(countPendingSales).mockResolvedValue(0);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('blocks without a stored token (sessionExpired)', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(null)));
    expect(await checkOfflineSaleGate()).toEqual({ ok: false, reason: 'sessionExpired' });
  });

  it('blocks an expired token (sessionExpired)', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(makeToken(Date.now() - 60_000))));
    expect(await checkOfflineSaleGate()).toEqual({ ok: false, reason: 'sessionExpired' });
  });

  it('blocks a token expiring within the 30-min buffer (sessionExpired)', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(makeToken(Date.now() + 10 * 60_000))));
    expect(await checkOfflineSaleGate()).toEqual({ ok: false, reason: 'sessionExpired' });
  });

  it('a token with >30min validity passes the auth gate', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(makeToken(Date.now() + 2 * 60 * 60_000))));
    // No catalog → next gate fires.
    expect(await checkOfflineSaleGate()).toEqual({ ok: false, reason: 'catalogMissing' });
  });

  it('blocks without a catalog snapshot (catalogMissing → read-only)', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(makeToken(Date.now() + 2 * 60 * 60_000))));
    expect(await checkOfflineSaleGate()).toEqual({ ok: false, reason: 'catalogMissing' });
  });

  it('blocks a catalog older than 24h (catalogTooOld)', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(makeToken(Date.now() + 2 * 60 * 60_000))));
    vi.mocked(getOfflineCatalog).mockResolvedValue(freshCatalog(Date.now() - 25 * 60 * 60_000));
    expect(await checkOfflineSaleGate()).toEqual({ ok: false, reason: 'catalogTooOld' });
  });

  it('passes with a fresh catalog, then blocks at the 200-pending cap', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(makeToken(Date.now() + 2 * 60 * 60_000))));
    vi.mocked(getOfflineCatalog).mockResolvedValue(freshCatalog());
    expect(await checkOfflineSaleGate()).toEqual({ ok: true });

    vi.mocked(countPendingSales).mockResolvedValue(200);
    expect(await checkOfflineSaleGate()).toEqual({ ok: false, reason: 'bufferFull' });
  });

  it('aligns the store against the active tenant before reading (no cross-tenant bleed)', async () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(envelope(makeToken(Date.now() + 2 * 60 * 60_000))));
    await checkOfflineSaleGate();
    expect(alignOfflineStore).toHaveBeenCalledWith('demo');
  });
});

describe('isTokenUsable (30-min buffer)', () => {
  it('accepts a token expiring in 31 minutes, rejects 10 minutes', () => {
    expect(isTokenUsable(makeToken(Date.now() + 31 * 60_000))).toBe(true);
    expect(isTokenUsable(makeToken(Date.now() + 10 * 60_000))).toBe(false);
  });

  it('rejects garbage tokens', () => {
    expect(isTokenUsable('not-a-jwt')).toBe(false);
    expect(isTokenUsable('h.###.s')).toBe(false);
  });
});

describe('captureOfflineSale', () => {
  it('stores (payload, key) as a pending record and signals the UI', async () => {
    const payload = { items: [], idempotencyKey: 'k1' };
    const res = await captureOfflineSale(payload, 'k1', 'demo');
    expect(res).toEqual({ ok: true });
    expect(queueSale).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: 'k1',
      tenantSlug: 'demo',
      payload,
      status: 'pending',
    }));
    expect(notifyQueueChanged).toHaveBeenCalled();
  });

  it('propagates a refused capture (cap/quota) without signalling success', async () => {
    vi.mocked(queueSale).mockResolvedValueOnce({ ok: false, reason: 'quota' });
    const res = await captureOfflineSale({}, 'k2', 'demo');
    expect(res).toEqual({ ok: false, reason: 'quota' });
    expect(notifyQueueChanged).not.toHaveBeenCalled();
  });
});

describe('isOffline', () => {
  it('tracks navigator.onLine', () => {
    expect(isOffline()).toBe(false); // jsdom default: online
  });
});
