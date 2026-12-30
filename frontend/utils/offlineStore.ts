// IndexedDB persistence for offline mode (contract: DB 'assopos-offline' v1).
// Two stores:
//   catalog:kv     key 'catalog:<slug>' → OfflineCatalog
//   pending-sales  keyPath 'idempotencyKey' → QueuedSale (one key per sale — a
//                  re-tap reuses the queued record, put is idempotent per key)
// Every record carries tenantSlug; anything that doesn't match the active
// tenant is wiped (catalog) or quarantined (queue, status 'failed' — visible
// in the reconciliation panel but never replayed cross-tenant).
// NO users/staff lists and NO customer PII live here (contract §5).
import type { Category, Product, Settings, Table, TaxRate } from '../../shared/types';

export const OFFLINE_DB_NAME = 'assopos-offline';
export const OFFLINE_DB_VERSION = 1;
const CATALOG_STORE = 'catalog:kv';
const SALES_STORE = 'pending-sales';
export const MAX_PENDING_SALES = 200;
export const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface OfflineCatalog {
  tenantSlug: string | null;
  fetchedAt: number;
  products: Product[];
  categories: Category[];
  taxRates: TaxRate[];
  settings: Settings | null;
  tables: Table[];
}

export type QueuedSaleStatus = 'pending' | 'synced' | 'failed';

export interface QueuedSale {
  idempotencyKey: string;
  tenantSlug: string | null;
  createdAt: number;
  // Exact process-payment body, replayed UNCHANGED (contract §2).
  payload: Record<string, unknown>;
  status: QueuedSaleStatus;
  lastError?: string;
  transactionId?: number;
}

export const catalogKey = (slug: string | null): string => `catalog:${slug ?? ''}`;

// Queue-count change signal for React subscribers (banner, panel).
export const QUEUE_CHANGED_EVENT = 'assopos:offline-queue-changed';
export const notifyQueueChanged = (): void => {
  try { window.dispatchEvent(new Event(QUEUE_CHANGED_EVENT)); } catch { /* non-browser: ignore */ }
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CATALOG_STORE)) db.createObjectStore(CATALOG_STORE);
      if (!db.objectStoreNames.contains(SALES_STORE)) db.createObjectStore(SALES_STORE, { keyPath: 'idempotencyKey' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (os: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = run(t.objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    t.oncomplete = () => db.close();
    t.onabort = () => {
      db.close();
      reject(t.error ?? new Error('IndexedDB transaction aborted'));
    };
  }));
}

// --- catalog:kv ---------------------------------------------------------

export async function saveOfflineCatalog(catalog: OfflineCatalog): Promise<void> {
  await tx(CATALOG_STORE, 'readwrite', os => os.put(catalog, catalogKey(catalog.tenantSlug)));
}

export async function getOfflineCatalog(slug: string | null): Promise<OfflineCatalog | null> {
  const value = await tx<OfflineCatalog | undefined>(CATALOG_STORE, 'readonly', os => os.get(catalogKey(slug)));
  return value ?? null;
}

// --- pending-sales ------------------------------------------------------

// All sales for a tenant, oldest first (queue is replayed oldest → newest).
export async function getAllSales(slug: string | null): Promise<QueuedSale[]> {
  const all = await tx<QueuedSale[]>(SALES_STORE, 'readonly', os => os.getAll());
  return all
    .filter(s => s.tenantSlug === slug)
    .sort((a, b) => a.createdAt - b.createdAt);
}

// Unsynced (still replayable) sales for a tenant, oldest first.
export async function getPendingSales(slug: string | null): Promise<QueuedSale[]> {
  return (await getAllSales(slug)).filter(s => s.status === 'pending');
}

export async function countPendingSales(slug: string | null): Promise<number> {
  const all = await tx<QueuedSale[]>(SALES_STORE, 'readonly', os => os.getAll());
  return all.filter(s => s.status === 'pending' && s.tenantSlug === slug).length;
}

export interface QueueResult { ok: boolean; reason?: 'cap' | 'quota' }

// Store a sale to replay later. Refuses at the 200-pending cap or on
// QuotaExceededError — the caller must show "buffer full" and NOT close the
// sale as successful. Putting the same idempotencyKey again (re-tap) simply
// overwrites with the identical record.
export async function queueSale(sale: QueuedSale): Promise<QueueResult> {
  if (await countPendingSales(sale.tenantSlug) >= MAX_PENDING_SALES) {
    return { ok: false, reason: 'cap' };
  }
  try {
    await tx(SALES_STORE, 'readwrite', os => os.put(sale));
    return { ok: true };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      return { ok: false, reason: 'quota' };
    }
    throw error;
  }
}

// 2xx: mark synced + attach transactionId, then prune (acked records are
// deleted; the intermediate 'synced' write keeps the record findable if the
// process dies between ack and prune).
export async function markSaleSynced(idempotencyKey: string, transactionId?: number): Promise<void> {
  const sale = await tx<QueuedSale | undefined>(SALES_STORE, 'readonly', os => os.get(idempotencyKey));
  if (!sale) return;
  await tx(SALES_STORE, 'readwrite', os =>
    os.put({ ...sale, status: 'synced', transactionId, lastError: undefined }));
  await tx(SALES_STORE, 'readwrite', os => os.delete(idempotencyKey));
}

// 4xx conflict: dead-letter — never auto-retried, visible in the panel.
export async function markSaleFailed(idempotencyKey: string, lastError: string): Promise<void> {
  const sale = await tx<QueuedSale | undefined>(SALES_STORE, 'readonly', os => os.get(idempotencyKey));
  if (!sale) return;
  await tx(SALES_STORE, 'readwrite', os =>
    os.put({ ...sale, status: 'failed', lastError }));
}

// Manager discard (reason recorded in the audit toast/log, contract §3.6).
export async function deleteSale(idempotencyKey: string): Promise<void> {
  await tx(SALES_STORE, 'readwrite', os => os.delete(idempotencyKey));
}

// --- tenant alignment ---------------------------------------------------

// Boot/tenant-switch guard (contract §5): delete catalog snapshots that don't
// belong to the active tenant and quarantine queue records from other tenants
// (status 'failed' — they show in the reconciliation panel but the pump, which
// only reads the active tenant's pending records, never replays them).
export async function alignOfflineStore(activeSlug: string | null): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([CATALOG_STORE, SALES_STORE], 'readwrite');
      const catalogs = t.objectStore(CATALOG_STORE);
      const catKeys = catalogs.getAllKeys();
      const catVals = catalogs.getAll();
      catVals.onsuccess = () => {
        const keys = catKeys.result as IDBValidKey[];
        const vals = catVals.result as OfflineCatalog[];
        vals.forEach((val, i) => {
          if (val.tenantSlug !== activeSlug) void catalogs.delete(keys[i]);
        });
      };
      const sales = t.objectStore(SALES_STORE);
      const salesReq = sales.getAll();
      salesReq.onsuccess = () => {
        (salesReq.result as QueuedSale[]).forEach(sale => {
          if (sale.tenantSlug !== activeSlug && sale.status !== 'failed') {
            void sales.put({ ...sale, status: 'failed', lastError: 'quarantined: tenant switched' });
          }
        });
      };
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error ?? new Error('IndexedDB align failed'));
      t.onabort = () => reject(t.error ?? new Error('IndexedDB align aborted'));
    });
  } finally {
    db.close();
  }
}

// Logout wipe (audit 055): the catalog snapshot ONLY — pending sales stay
// (they replay on next login; deleting them would silently drop money).
export async function wipeOfflineCatalogOnly(slug: string | null): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([CATALOG_STORE], 'readwrite');
      void t.objectStore(CATALOG_STORE).delete(catalogKey(slug));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error ?? new Error('IndexedDB catalog wipe failed'));
    });
  } finally {
    db.close();
  }
}

// Full wipe of one tenant's offline data (tenant switch / tests — would also
// delete that tenant's pending sales, so it is NOT the logout path).
export async function wipeTenantData(slug: string | null): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([CATALOG_STORE, SALES_STORE], 'readwrite');
      void t.objectStore(CATALOG_STORE).delete(catalogKey(slug));
      const sales = t.objectStore(SALES_STORE);
      const req = sales.getAll();
      req.onsuccess = () => {
        (req.result as QueuedSale[]).forEach(sale => {
          if (sale.tenantSlug === slug) void sales.delete(sale.idempotencyKey);
        });
      };
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error ?? new Error('IndexedDB wipe failed'));
    });
  } finally {
    db.close();
  }
}
