import React, { createContext, useContext, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  User, Product, Category, Settings,
  Transaction, Tab, Till, StockItem, StockAdjustment, OrderActivityLog,
  Room, Table, TableCheck, TaxRate
} from '../../shared/types';
import * as api from '../services/apiService';
import { subscribeToUpdates, isAuthTokenReady } from '../services/apiBase';
import { loadPersistedState, updatePersistedState } from '../utils/persistState';
import { saveOfflineCatalog } from '../utils/offlineStore';
import { useSessionContext } from './SessionContext';
import { useToast } from './ToastContext';

interface GlobalDataContextType {
  appData: {
    products: Product[];
    categories: Category[];
    users: User[];
    tills: Till[];
    settings: Settings | null;
    transactions: Transaction[];
    tabs: Tab[];
    stockItems: StockItem[];
    stockAdjustments: StockAdjustment[];
    orderActivityLogs: OrderActivityLog[];
    rooms: Room[];
    tables: Table[];
    tableChecks: TableCheck[];
    taxRates: TaxRate[];
  };
  isLoading: boolean;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  makableVariantIds: Set<number>;
  // Per-variant max makable UNITS: floor(min over recipe lines of stock/qtyPerUnit).
  // Infinity = no recipe (unbounded), 0 = unmakable. Client-side hint only; the
  // backend 400 INSUFFICIENT_STOCK stays authoritative.
  maxMakableByVariantId: Map<number, number>;
  currentTillName: string;
  fetchData: () => Promise<void>;
  debouncedFetchData: () => void;
}

const GlobalDataContext = createContext<GlobalDataContextType | undefined>(undefined);

interface GlobalDataProviderProps {
  children: React.ReactNode;
}

export const GlobalDataProvider: React.FC<GlobalDataProviderProps> = ({ children }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [appData, setAppData] = useState<{
    products: Product[];
    categories: Category[];
    users: User[];
    tills: Till[];
    settings: Settings | null;
    transactions: Transaction[];
    tabs: Tab[];
    stockItems: StockItem[];
    stockAdjustments: StockAdjustment[];
    orderActivityLogs: OrderActivityLog[];
    rooms: Room[];
    tables: Table[];
    tableChecks: TableCheck[];
    taxRates: TaxRate[];
  }>({
    products: [], categories: [], users: [], tills: [], settings: null,
    transactions: [], tabs: [], stockItems: [], stockAdjustments: [], orderActivityLogs: [],
    rooms: [], tables: [], tableChecks: [], taxRates: []
  });
  const [isLoading, setIsLoading] = useState(true);

  // Latest appData for use inside fetchData without re-creating it on every change.
  const appDataRef = useRef(appData);
  appDataRef.current = appData;

  const { assignedTillId, currentUser, handleLogout } = useSessionContext();

  // Ref to store timeout ID for cleanup on unmount
  const debounceTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Monotonic generation for fetchData runs. If a second fetch starts while an
  // older one is in flight (login transition, notifyUpdates while reloading),
  // the older response must not clobber the newer one's appData.
  const fetchGenerationRef = useRef(0);

  // Debounce function to prevent rapid API calls
  const debounce = (func: Function, delay: number) => {
    return (...args: any[]) => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }
      debounceTimeoutRef.current = setTimeout(() => func.apply(null, args), delay);
    };
  };

  // Cleanup timeout on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }
    };
  }, []);

  const fetchData = useCallback(async () => {
    // Check if user is still authenticated before making API calls
    // This prevents API calls after logout (e.g., from in-flight operations that trigger notifyUpdates)
    if (!currentUser || !isAuthTokenReady()) {
      console.log(t('globalDataContext.fetchDataNotAuthenticated'));
      setIsLoading(false);
      return;
    }

    // Monotonic token for this fetch run: if a newer fetch starts while this
    // one is in flight, this run must not write state, toast, or clear loading.
    const generation = ++fetchGenerationRef.current;

    // Bug 010: these four collections are consumed only by the AdminPanel,
    // which never mounts for non-Admin sessions (MainPOSInterface gates on
    // role === 'Admin'). A cashier cold-start skips them instead of paying
    // for four endpoints it can never display; the pre-resolved empty lists
    // keep the tuple positions below unchanged.
    const isAdmin = currentUser.role === 'Admin';

    try {
      // Use Promise.allSettled to handle partial failures gracefully
      // This allows the app to continue functioning even if some services fail
      const results = await Promise.allSettled([
        api.getProducts(),
        api.getCategories(),
        isAdmin ? api.getUsers() : Promise.resolve<User[]>([]),
        api.getTills(),
        api.getSettings(),
        isAdmin ? api.getTransactions() : Promise.resolve<Transaction[]>([]),
        api.getTabs(),
        api.getStockItems(),
        isAdmin ? api.getStockAdjustments() : Promise.resolve<StockAdjustment[]>([]),
        isAdmin ? api.getOrderActivityLogs() : Promise.resolve<OrderActivityLog[]>([]),
        api.getRooms(),
        api.getTables(),
        api.getTableChecks(),
        api.getTaxRates()
      ]);

      const failures: string[] = [];

      // Extract successful results, using empty arrays as fallback for failed services.
      // Typed per-slot (Promise.allSettled keeps tuple positions; .map would not).
      function unwrap<T>(result: PromiseSettledResult<T>, fallback: T, serviceName: string): T {
        if (result.status === 'fulfilled') {
          // An API/cache response that isn't an array where one is expected
          // (e.g. an error object) must not reach consumers like .filter/.reduce.
          if (Array.isArray(fallback) && !Array.isArray(result.value)) {
            console.error(`Failed to load ${serviceName}: non-array response`);
            failures.push(serviceName);
            return fallback;
          }
          return result.value;
        }
        console.error(`Failed to load ${serviceName}:`, result.reason);
        failures.push(serviceName);
        return fallback;
      }

      const [
        productsResult, categoriesResult, usersResult, tillsResult, settingsResult, transactionsResult, tabsResult,
        stockItemsResult, stockAdjustmentsResult, orderActivityLogsResult, roomsResult, tablesResult, tableChecksResult, taxRatesResult
      ] = results;

      // Stale response guard: a newer fetch has started since this one —
      // discard these results so they don't overwrite the newer appData.
      if (generation !== fetchGenerationRef.current) {
        return;
      }
      const products = unwrap(productsResult, [] as Product[], 'products');
      const categories = unwrap(categoriesResult, [] as Category[], 'categories');
      const users = unwrap(usersResult, [] as User[], 'users');
      const tills = unwrap(tillsResult, [] as Till[], 'tills');
      // A failed refresh keeps the last known settings: null tears the whole app
      // down to the "cannot operate" screen (MainPOSInterface), so a single
      // transient 5xx must not wipe a settings object that was already loaded.
      const settings = unwrap(settingsResult, appDataRef.current.settings, 'settings');
      const transactions = unwrap(transactionsResult, [] as Transaction[], 'transactions');
      const tabs = unwrap(tabsResult, [] as Tab[], 'tabs');
      const stockItems = unwrap(stockItemsResult, [] as StockItem[], 'stockItems');
      const stockAdjustments = unwrap(stockAdjustmentsResult, [] as StockAdjustment[], 'stockAdjustments');
      const orderActivityLogs = unwrap(orderActivityLogsResult, [] as OrderActivityLog[], 'orderActivityLogs');
      const rooms = unwrap(roomsResult, [] as Room[], 'rooms');
      const tables = unwrap(tablesResult, [] as Table[], 'tables');
      const tableChecks = unwrap(tableChecksResult, [] as TableCheck[], 'tableChecks');
      const taxRates = unwrap(taxRatesResult, [] as TaxRate[], 'taxRates');

      setAppData({
        products, categories, users, tills, settings, transactions, tabs,
        stockItems, stockAdjustments, orderActivityLogs, rooms, tables, tableChecks, taxRates
      });

      // Refresh the offline catalog snapshot (contract §5): only the
      // sale-relevant collections — NO users/staff list, NO customer PII.
      // Only a FULLY-successful sweep may snapshot: a partial sweep with
      // fallback [] would poison kiosk offline mode with empty collections
      // and reset the 24h staleness clock (audit 056).
      // Fire-and-forget: offline support must never block the online UI.
      if (failures.length === 0) {
        void saveOfflineCatalog({
          tenantSlug: loadPersistedState().tenantSlug,
          fetchedAt: Date.now(),
          products, categories, taxRates, settings, tables,
        }).catch(() => { /* quota/private mode: offline stays unavailable */ });
      }

      // Show user-facing notification if some services failed
      if (failures.length > 0) {
        const errorMessage = failures.length === 1
          ? t('globalDataContext.dataLoadFailed', { service: failures[0] })
          : t('globalDataContext.multipleDataLoadFailed', { count: failures.length });
        addToast(errorMessage, 'warning', 10000);
      }
    } catch (error) {
      console.error(t('globalDataContext.failedToFetchInitialData'), error);
      if (generation === fetchGenerationRef.current) {
        addToast(t('globalDataContext.criticalDataLoadError'), 'error', 10000);
      }
    } finally {
      // Only the newest fetch may clear the loading state — a stale one
      // finishing early must not unblock the UI while the newer fetch runs.
      if (generation === fetchGenerationRef.current) {
        setIsLoading(false);
      }
    }
  }, [currentUser, t, addToast]);

  // Debounced version of fetchData to prevent multiple rapid calls
  const debouncedFetchData = useCallback(debounce(fetchData, 300), [fetchData]);

  useEffect(() => {
    // Only fetch data when user is authenticated AND token is ready
    // This prevents API calls on the login screen and ensures auth token is available
    if (!currentUser) {
      setIsLoading(false);
      return;
    }
    
    // Check if authentication token is ready before making API calls
    if (!isAuthTokenReady()) {
      // Token not ready yet, wait and try again
      const checkTokenInterval = setInterval(() => {
        // Stop polling if user logged out
        if (!currentUser) {
          clearInterval(checkTokenInterval);
          return;
        }
        if (isAuthTokenReady()) {
          clearInterval(checkTokenInterval);
          setIsLoading(true);
          fetchData();
        }
      }, 50); // Check every 50ms

      // Cleanup interval after 5 seconds to prevent infinite checking
      const timeoutId = setTimeout(() => {
        clearInterval(checkTokenInterval);
        // If token still not ready after timeout, clear loading state to prevent indefinite hang
        if (!isAuthTokenReady()) {
          console.error(t('globalDataContext.authTokenTimeout'));
          setIsLoading(false);
          // Clear the invalid user session to force re-login
          handleLogout();
        }
      }, 5000);

      return () => {
        clearInterval(checkTokenInterval);
        clearTimeout(timeoutId);
      };
    }
    
    // Set loading to true before fetching data
    setIsLoading(true);
    
    // Fetch data when user is logged in and token is ready
    fetchData();
    const unsubscribe = subscribeToUpdates(debouncedFetchData);
    return () => unsubscribe();
  }, [fetchData, debouncedFetchData, currentUser, handleLogout]);

  // --- STOCK & PRODUCT COMPUTATIONS ---
  const maxMakableByVariantId = useMemo(() => {
    const caps = new Map<number, number>();
    // Inventory feature off = no stock gating; every variant is unbounded.
    if (appData.settings?.features?.inventory === false) {
      appData.products.forEach(product => product.variants.forEach(variant => caps.set(variant.id, Infinity)));
      return caps;
    }
    // Stock data not fetched yet: empty stockMap would cap every variant at 0 and
    // gate add-to-cart with "Available: 0" toasts. Skip gating while loading
    // (buttons enabled transiently; backend still guards) rather than error-toast every tap.
    if (isLoading) {
      appData.products.forEach(product => product.variants.forEach(variant => caps.set(variant.id, Infinity)));
      return caps;
    }
    const stockMap = new Map(appData.stockItems.map(item => [item.id, item.quantity]));
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    appData.products.forEach(product => {
      product.variants.forEach(variant => {
        // Only consider valid stock consumption records (with proper UUID format and existing stock items)
        const validStockConsumptions = variant.stockConsumption.filter(
          ({ stockItemId }) => uuidRegex.test(stockItemId) && stockMap.has(stockItemId)
        );

        if (validStockConsumptions.length < variant.stockConsumption.length) {
          // Invalid stock references → not makable; log warning as before
          const invalidRefs = variant.stockConsumption.filter(
            ({ stockItemId }) => !uuidRegex.test(stockItemId) || !stockMap.has(stockItemId)
          );
          console.warn(t('globalDataContext.variantInvalidStockRefs', { variantId: variant.id, productName: product.name, variantName: variant.name }),
                       invalidRefs.map(ref => ref.stockItemId));
          caps.set(variant.id, 0);
          return;
        }

        // No recipe = unbounded; otherwise the binding ingredient caps the count.
        let cap = Infinity;
        for (const { stockItemId, quantity } of validStockConsumptions) {
          cap = Math.min(cap, Math.floor((stockMap.get(stockItemId) ?? 0) / quantity));
          if (cap === 0) break;
        }
        caps.set(variant.id, cap);
      });
    });
    return caps;
  }, [isLoading, appData.stockItems, appData.products, t]);

  const makableVariantIds = useMemo(() => {
    const makableIds = new Set<number>();
    maxMakableByVariantId.forEach((cap, variantId) => {
      if (cap >= 1) makableIds.add(variantId);
    });
    return makableIds;
  }, [maxMakableByVariantId]);

  const currentTillName = useMemo(() => {
    if (!assignedTillId) return t('globalDataContext.tillNotConfigured');
    const live = appData.tills.find(t => t.id === assignedTillId)?.name;
    if (live) return live;
    // The tills list needs an authenticated fetch: on a fresh launch (login
    // screen after logout, or before data lands) fall back to the name
    // persisted in the envelope instead of the unknown-till placeholder.
    return loadPersistedState().assignedTillName ?? t('globalDataContext.unknownTill');
  }, [assignedTillId, appData.tills, t]);

  // Snapshot the bound till's name into the envelope while the list is known,
  // so the login screen can render it when the list is no longer fetchable.
  useEffect(() => {
    if (!assignedTillId) return;
    const name = appData.tills.find(tl => tl.id === assignedTillId)?.name;
    if (name && loadPersistedState().assignedTillName !== name) {
      updatePersistedState({ assignedTillName: name });
    }
  }, [assignedTillId, appData.tills]);

  const value: GlobalDataContextType = useMemo(() => ({
    appData,
    isLoading,
    setIsLoading,
    makableVariantIds,
    maxMakableByVariantId,
    currentTillName,
    fetchData,
    debouncedFetchData
  }), [appData, isLoading, makableVariantIds, maxMakableByVariantId, currentTillName, fetchData, debouncedFetchData]);

  return (
    <GlobalDataContext.Provider value={value}>
      {children}
    </GlobalDataContext.Provider>
  );
};

export const useGlobalDataContext = () => {
  const { t } = useTranslation();
  const context = useContext(GlobalDataContext);
  if (context === undefined) {
    throw new Error(t('globalDataContext.contextError'));
  }
  return context;
};