import { describe, it, expect, beforeEach } from 'vitest';
import {
  saveOfflineCatalog,
  getOfflineCatalog,
  queueSale,
  countPendingSales,
  getPendingSales,
  getAllSales,
  markSaleSynced,
  markSaleFailed,
  deleteSale,
  alignOfflineStore,
  wipeTenantData,
  catalogKey,
  MAX_PENDING_SALES,
  type QueuedSale,
} from '../../utils/offlineStore';

// CONTRACT-offline-mode §5 — offlineStore behaviour. No fake-indexeddb
// dependency allowed (contract §10), so a minimal in-memory IndexedDB shim
// backs the tests: open/createObjectStore/transaction/objectStore with the
// subset of requests offlineStore uses, event-shaped like the real API
// (requests complete in microtasks, tx.oncomplete after all of them).
type Row = Record<string, unknown>;
const KEYPATHS: Record<string, string | null> = {
  'catalog:kv': null,
  'pending-sales': 'idempotencyKey',
};
const STORE_NAMES = Object.keys(KEYPATHS);

function createIDBShim() {
  const databases = new Map<string, Map<string, Map<IDBValidKey, Row>>>();

  const makeRequest = (getResult: () => unknown, txObj: { _scheduleComplete(): void }) => {
    const req: { result?: unknown; error: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
      result: undefined, error: null, onsuccess: null, onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = getResult();
        req.onsuccess?.();
      } catch (e) {
        req.error = e;
        req.onerror?.();
      }
      txObj._scheduleComplete();
    });
    return req;
  };

  const makeStore = (dbData: Map<string, Map<IDBValidKey, Row>>, name: string, txObj: { _scheduleComplete(): void }) => {
    const data = dbData.get(name)!;
    const keyPath = KEYPATHS[name];
    return {
      get: (key: IDBValidKey) => makeRequest(() => data.get(key), txObj),
      getAll: () => makeRequest(() => Array.from(data.values()), txObj),
      getAllKeys: () => makeRequest(() => Array.from(data.keys()), txObj),
      put: (value: Row, key?: IDBValidKey) => makeRequest(() => {
        const k = keyPath ? (value as Record<string, IDBValidKey>)[keyPath] : key;
        data.set(k!, value);
        return k;
      }, txObj),
      delete: (key: IDBValidKey) => makeRequest(() => { data.delete(key); }, txObj),
    };
  };

  return {
    open: (_name: string, _version?: number) => {
      const req: {
        result: unknown; error: unknown;
        onupgradeneeded: ((e: unknown) => void) | null;
        onsuccess: (() => void) | null; onerror: (() => void) | null;
      } = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        let dbData = databases.get(_name);
        let fresh = false;
        if (!dbData) {
          dbData = new Map();
          databases.set(_name, dbData);
          for (const s of STORE_NAMES) dbData.set(s, new Map());
          fresh = true;
        }
        const db = {
          objectStoreNames: { contains: (n: string) => dbData!.has(n) },
          createObjectStore: (n: string) => { dbData!.set(n, new Map()); return {}; },
          transaction: (_storeNames: string | string[], _mode: string) => {
            const t = {
              oncomplete: (() => void 0) as (() => void) | null,
              onerror: null as (() => void) | null,
              onabort: null as (() => void) | null,
              _fired: false,
              _scheduleComplete() {
                if (t._fired) return;
                t._fired = true;
                // oncomplete fires after ALL request microtasks have run.
                setTimeout(() => t.oncomplete?.(), 0);
              },
              objectStore: (n: string) => makeStore(dbData!, n, t),
            };
            return t;
          },
          close: () => undefined,
        };
        req.result = db;
        if (fresh) req.onupgradeneeded?.({ target: req });
        req.onsuccess?.();
      });
      return req;
    },
  };
}

const installShim = (): void => {
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = createIDBShim();
};

const sale = (key: string, overrides: Partial<QueuedSale> = {}): QueuedSale => ({
  idempotencyKey: key,
  tenantSlug: 'demo',
  createdAt: Date.now(),
  payload: { idempotencyKey: key },
  status: 'pending',
  ...overrides,
});

const emptyCatalog = (slug: string | null, fetchedAt = Date.now()) => ({
  tenantSlug: slug, fetchedAt, products: [], categories: [], taxRates: [], settings: null, tables: [],
});

describe('offlineStore (IndexedDB assopos-offline v1)', () => {
  beforeEach(installShim);

  it('stores and reads a per-tenant catalog snapshot', async () => {
    await saveOfflineCatalog(emptyCatalog('demo', 1234));
    const cat = await getOfflineCatalog('demo');
    expect(cat?.fetchedAt).toBe(1234);
    expect(cat?.tenantSlug).toBe('demo');
    expect(await getOfflineCatalog('other')).toBeNull();
  });

  it('re-tap reuses the queued record: same idempotencyKey → one record', async () => {
    expect(await queueSale(sale('k1'))).toEqual({ ok: true });
    // Cashier taps Confirm again (same intent): capture stores under the SAME
    // key — the queue must not grow.
    expect(await queueSale({ ...sale('k1'), createdAt: Date.now() + 5 })).toEqual({ ok: true });
    const all = await getAllSales('demo');
    expect(all).toHaveLength(1);
    expect(all[0].idempotencyKey).toBe('k1');
  });

  it('refuses the 201st pending sale at the 200 cap', async () => {
    for (let i = 0; i < MAX_PENDING_SALES; i++) {
      const res = await queueSale(sale(`k${i}`));
      if (!res.ok) throw new Error(`cap hit early at ${i}`);
    }
    expect(await countPendingSales('demo')).toBe(MAX_PENDING_SALES);
    expect(await queueSale(sale('overflow'))).toEqual({ ok: false, reason: 'cap' });
    expect(await countPendingSales('demo')).toBe(MAX_PENDING_SALES);
  });

  it('2xx ack: marks synced (with transactionId) then prunes', async () => {
    await queueSale(sale('k1'));
    await markSaleSynced('k1', 42);
    expect(await getAllSales('demo')).toHaveLength(0);
    expect(await countPendingSales('demo')).toBe(0);
  });

  it('4xx dead-letter: failed with lastError, never pending again', async () => {
    await queueSale(sale('k1'));
    await markSaleFailed('k1', 'INSUFFICIENT_STOCK');
    const all = await getAllSales('demo');
    expect(all).toHaveLength(1);
    expect(all[0].status).toBe('failed');
    expect(all[0].lastError).toBe('INSUFFICIENT_STOCK');
    expect(await getPendingSales('demo')).toHaveLength(0);
  });

  it('replays oldest first and only the active tenant', async () => {
    const t0 = Date.now();
    await queueSale(sale('old', { createdAt: t0 }));
    await queueSale(sale('new', { createdAt: t0 + 1000 }));
    await queueSale(sale('foreign', { tenantSlug: 'other', createdAt: t0 - 500 }));
    const pending = await getPendingSales('demo');
    expect(pending.map(s => s.idempotencyKey)).toEqual(['old', 'new']);
  });

  it('tenant switch: foreign catalog wiped, foreign queue quarantined (never replayed)', async () => {
    await saveOfflineCatalog(emptyCatalog('demo'));
    await saveOfflineCatalog(emptyCatalog('other'));
    await queueSale(sale('mine'));
    await queueSale(sale('theirs', { tenantSlug: 'other' }));

    await alignOfflineStore('demo');

    expect(await getOfflineCatalog('other')).toBeNull();
    expect(await getOfflineCatalog('demo')).not.toBeNull();
    const theirs = (await getAllSales('other'))[0];
    expect(theirs.status).toBe('failed');
    expect(theirs.lastError).toContain('quarantined');
    expect((await getPendingSales('demo')).map(s => s.idempotencyKey)).toEqual(['mine']);
  });

  it('wipeTenantData removes catalog + queue for the tenant', async () => {
    await saveOfflineCatalog(emptyCatalog('demo'));
    await queueSale(sale('k1'));
    await wipeTenantData('demo');
    expect(await getOfflineCatalog('demo')).toBeNull();
    expect(await getAllSales('demo')).toHaveLength(0);
  });

  it('deleteSale removes a record (manager discard)', async () => {
    await queueSale(sale('k1'));
    await deleteSale('k1');
    expect(await getAllSales('demo')).toHaveLength(0);
  });

  it('catalogKey namespaces per tenant', () => {
    expect(catalogKey('demo')).toBe('catalog:demo');
    expect(catalogKey(null)).toBe('catalog:');
  });
});
