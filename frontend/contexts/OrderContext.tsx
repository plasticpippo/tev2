import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useTranslation } from 'react-i18next';
import type { OrderItem, Product, ProductVariant, TableCheck, Tab } from '../../shared/types';
import * as api from '../services/apiService';
import { useSessionContext } from './SessionContext';
import { useGlobalDataContext } from './GlobalDataContext';
import { useToast } from './ToastContext';
import { getEffectiveTaxRate } from '../utils/taxRateUtils';
import { isOffline } from '../utils/offline';

interface OrderContextType {
  orderItems: OrderItem[];
  setOrderItems: React.Dispatch<React.SetStateAction<OrderItem[]>>;
  isLoadingOrderSession: boolean;
  setIsLoadingOrderSession: React.Dispatch<React.SetStateAction<boolean>>;
  activeTab: any; // Using any for now until we define the full Tab type in the TabManagementContext
  setActiveTab: React.Dispatch<React.SetStateAction<any>>;
  // Parallel target for table service: the check currently loaded into the cart.
  // Independent of tabs; only one of activeTab / activeTableCheck is set at a time.
  activeTableCheck: TableCheck | null;
  setActiveTableCheck: React.Dispatch<React.SetStateAction<TableCheck | null>>;
  handleAddToCart: (variant: ProductVariant, product: Product) => void;
  handleUpdateQuantity: (orderItemId: string, newQuantity: number) => void;
  clearOrder: (logActivity?: boolean) => void;
}

const OrderContext = createContext<OrderContextType | undefined>(undefined);

// Variant/quantity tally: session items carry client-side line ids, check/tab
// items carry their own — only variantId + quantity identify content.
const tallyByVariant = (items: OrderItem[]): Map<number, number> => {
  const m = new Map<number, number>();
  for (const it of Array.isArray(items) ? items : []) {
    m.set(it.variantId, (m.get(it.variantId) ?? 0) + it.quantity);
  }
  return m;
};

const sameTally = (a: Map<number, number>, b: Map<number, number>): boolean => {
  if (a.size !== b.size) return false;
  for (const [vid, q] of a) {
    if (b.get(vid) !== q) return false;
  }
  return true;
};

// True when `items` are exactly the lines of an open table check or bar tab.
// A cart that mirrors an open order came from the order-session (Load
// check/tab persists them for payment) — restoring it as a free-standing cart
// lets a table tap auto-send the mirrored lines into the open check again.
const cartMirrorsOpenOrder = (items: OrderItem[], checks: TableCheck[], tabs: Tab[]): boolean => {
  if (items.length === 0) return false;
  const t = tallyByVariant(items);
  return (
    checks.some(c => c.status !== 'paid' && sameTally(t, tallyByVariant(c.items))) ||
    tabs.some(tb => sameTally(t, tallyByVariant(tb.items)))
  );
};

interface OrderProviderProps {
  children: React.ReactNode;
}

export const OrderProvider: React.FC<OrderProviderProps> = ({ children }) => {
  const { t } = useTranslation();
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [isLoadingOrderSession, setIsLoadingOrderSession] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab | null>(null);
  const [activeTableCheck, setActiveTableCheck] = useState<TableCheck | null>(null);
  
  // Use ref to track if we're in the initial load phase
  // This prevents saves during the initial load without relying on timeouts
  const isInitialLoadRef = useRef(false);

  // Items restored from the order-session on the latest boot, awaiting the
  // open-check/tab mirror reconciliation (see the effect after clearOrder).
  const pendingRestoreRef = useRef<OrderItem[] | null>(null);

  const { currentUser } = useSessionContext();
  const { appData, isLoading: isDataLoading, maxMakableByVariantId } = useGlobalDataContext();
  const { addToast } = useToast();

  // Helper function to resolve the effective tax rate for a variant
  // Priority: variant.taxRate → settings.defaultTaxRate → 0
  const resolveEffectiveTaxRate = (variant: ProductVariant): number => {
    return getEffectiveTaxRate(
      variant.taxRate,
      appData.settings?.tax?.defaultTaxRate
    );
  };

  // Load order session when user logs in
  useEffect(() => {
    // Ignore stale responses: if the user changed while the GET was in flight,
    // its old items must not clobber the current cart (e.g. a check just
    // loaded for payment — the 500ms autosave would then persist the old
    // items back over it).
    let cancelled = false;

    const loadOrderSession = async () => {
      if (currentUser) {
        setIsLoadingOrderSession(true);
        isInitialLoadRef.current = true;

      try {
        const session = await api.getOrderSession();
        if (cancelled) return;
        if (session && session.items) {
          const sanitizedItems = session.items.map(item => ({
            ...item,
            price: Number(item.price),
            quantity: Number(item.quantity),
            effectiveTaxRate: Number(item.effectiveTaxRate) || 0,
            taxRateId: item.taxRateId ?? null,
            taxRateName: item.taxRateName || 'Standard',
            taxRatePercent: item.taxRatePercent || Math.round((Number(item.effectiveTaxRate) || 0) * 100),
          }));
          pendingRestoreRef.current = sanitizedItems;
          setOrderItems(sanitizedItems);
          } else {
          // No session found: cart stays empty
          pendingRestoreRef.current = null;
          setOrderItems([]);
        }
        } catch (error) {
          if (cancelled) return;
          console.error(t('orderContext.failedToLoadSession'), error);
          pendingRestoreRef.current = null;
          setOrderItems([]);
        } finally {
          if (!cancelled) {
            setIsLoadingOrderSession(false);
            // Use a small timeout to ensure the state update has been processed
            // before allowing saves to proceed
            setTimeout(() => {
              isInitialLoadRef.current = false;
            }, 50);
          }
        }
      } else {
        // If no user is logged in, ensure order items are cleared
        setOrderItems([]);
        setIsLoadingOrderSession(false);
      }
    };

    loadOrderSession();
    return () => { cancelled = true; };
  }, [currentUser]);

  // Save order session whenever orderItems change (with debounce)
  useEffect(() => {
    // Skip save if no user, still loading, or during initial load phase
    if (!currentUser || isLoadingOrderSession || isInitialLoadRef.current) {
      return;
    }

    // Only save if we have actual order items
    if (orderItems && orderItems.length > 0) {
      const saveSession = async () => {
        try {
          const result = await api.saveOrderSession(orderItems);
          if (result && result.id) {
            // Update the last loaded session ID to match the saved session
          } else {
            console.warn(t('orderContext.sessionSaveFailed'));
          }
        } catch (error) {
          // A silently stale server session makes later payments fail with a
          // 500 — tell the user instead of leaving an unhandled rejection.
          // Offline, the queue-then-replay path IS the design: the banner
          // already says we're offline, and one toast per cart mutation
          // while offline is noise (audit 055).
          console.error(t('orderContext.sessionSaveFailed'), error);
          if (!isOffline()) {
            addToast(t('orderContext.sessionSaveFailed'), 'error', 5000);
          }
        }
      };

      // Debounce the save operation to avoid too many API calls
      const timeoutId = setTimeout(saveSession, 500);
      return () => clearTimeout(timeoutId);
    } else if (orderItems && orderItems.length === 0) {
      // If we have no order items but a user is logged in, clear any existing session.
      // This prevents creating empty sessions on initialization. Debounced like the
      // save path: rapid quantity-to-zero taps (or clear + add) would otherwise fire
      // one DELETE-equivalent save per keystroke.
      const clearSession = async () => {
        try {
          const result = await api.saveOrderSession(orderItems);
          if (result && result.id) {
            // Session saved (idempotent empty save after a settled check): nothing to report.
          } else {
            console.warn(t('orderContext.emptySessionSaveFailed'));
          }
        } catch (error) {
          console.error(t('orderContext.failedToSaveEmptySession'), error);
        }
      };

      const timeoutId = setTimeout(clearSession, 500);
      return () => clearTimeout(timeoutId);
    }
  }, [orderItems, currentUser, isLoadingOrderSession]);

  // Cumulative stock cap (client-side hint; backend 400 stays authoritative).
  // Existing recipe-bound items: quantity is capped by total in cart vs stock.
  const stockCap = (variantId: number): number => maxMakableByVariantId.get(variantId) ?? Infinity;
  const cartQuantity = (variantId: number): number =>
    orderItems.filter(item => item.variantId === variantId).reduce((sum, item) => sum + item.quantity, 0);
  const stockLimitMessage = (name: string, cap: number, requested: number): string =>
    t('errors:api.stockItems.insufficientStock', { name, available: cap, required: requested });

  const handleAddToCart = (variant: ProductVariant, product: Product) => {
    const cap = stockCap(variant.id);
    const inCart = cartQuantity(variant.id);
    if (inCart + 1 > cap) {
      addToast(stockLimitMessage(`${product.name} - ${variant.name}`, cap, inCart + 1), 'warning', 7000);
      return;
    }
    const existingItem = orderItems.find(item => item.variantId === variant.id);
    if (existingItem) {
      handleUpdateQuantity(existingItem.id, existingItem.quantity + 1);
    } else {
      const effectiveRate = resolveEffectiveTaxRate(variant);
      const taxRate = variant.taxRate || appData.settings?.tax?.defaultTaxRate;
      const newOrderItem: OrderItem = {
        id: uuidv4(),
        variantId: variant.id,
        productId: product.id,
        name: `${product.name} - ${variant.name}`,
        price: Number(variant.price),
        quantity: 1,
        effectiveTaxRate: effectiveRate,
        taxRateId: taxRate?.id ?? null,
        taxRateName: taxRate?.name ?? 'Standard',
        taxRatePercent: Math.round(effectiveRate * 100),
      };
      // Ensure the name is not empty or undefined
      if (!newOrderItem.name || newOrderItem.name.trim() === '') {
        newOrderItem.name = t('orderContext.itemFallbackName', { variantId: newOrderItem.variantId });
      }
      setOrderItems([...orderItems, newOrderItem]);
    }
  };

  const handleUpdateQuantity = (orderItemId: string, newQuantity: number) => {
    const itemToUpdate = orderItems.find(item => item.id === orderItemId);
    if (!itemToUpdate || !currentUser) return;

    const oldQuantity = itemToUpdate.quantity;

    // Only gate increases: the cap is on cumulative cart quantity vs stock.
    if (newQuantity > oldQuantity && newQuantity > stockCap(itemToUpdate.variantId)) {
      const cap = stockCap(itemToUpdate.variantId);
      addToast(stockLimitMessage(
        itemToUpdate.name || t('orderContext.itemFallbackName', { variantId: itemToUpdate.variantId }),
        cap,
        newQuantity
      ), 'warning', 7000);
      return;
    }

    // Log if quantity is decreased
    if (newQuantity < oldQuantity) {
      const quantityRemoved = oldQuantity - newQuantity;
      api.saveOrderActivityLog({
        action: 'Item Removed',
        details: `${quantityRemoved} x ${itemToUpdate.name || t('orderContext.itemFallbackName', { variantId: itemToUpdate.variantId })}`,
        userId: currentUser.id,
        userName: currentUser.name,
      });
    }

    // Update the state
    if (newQuantity <= 0) {
      setOrderItems(orderItems.filter(item => item.id !== orderItemId));
    } else {
      setOrderItems(orderItems.map(item =>
        item.id === orderItemId ? { ...item, quantity: newQuantity } : item
      ));
    }
  };
  
  const clearOrder = (logActivity: boolean = true) => {
    if (logActivity && orderItems.length > 0 && currentUser) {
      // Fix items without names before logging
      const correctedItems = orderItems.map(item => ({
        ...item,
        name: item.name && item.name.trim() !== '' ? item.name : t('orderContext.itemFallbackName', { variantId: item.variantId })
      }));
      api.saveOrderActivityLog({
        action: 'Order Cleared',
        details: correctedItems,
        userId: currentUser.id,
        userName: currentUser.name,
      });
    }
    setOrderItems([]);
    setActiveTab(null);
    setActiveTableCheck(null);
    // Clear the server session immediately. The debounced empty-save below
    // leaves a 500ms window (a reload/reboot kills the pending timer) where
    // items already sent to a check/tab or just paid survive server-side and
    // come back as 'Current Order' on boot — the next table tap then
    // auto-sent them into the open check again (duplicate billing). The
    // debounced save re-writes [] idempotently afterwards.
    api.saveOrderSession([]).catch((error) => {
      console.error(t('orderContext.failedToSaveEmptySession'), error);
    });
  };

  // Boot-restore reconciliation: a session restored from the server may be
  // the mirror of an open table check or bar tab — Load check/tab persists
  // those lines into the session so payment can settle them, so a reload
  // while a check is open resurrected them as a free-standing cart, and the
  // next table tap auto-sent them into the open check (items and total
  // exactly doubled). Once the data sweep has landed, drop a restored cart
  // that exactly mirrors an open check/tab and clear its session.
  // ponytail: exact-match only — a session saved from a check mirror plus
  // extra lines added afterwards still restores; a session "bound to
  // checkId" field on the order-session row would close that gap.
  useEffect(() => {
    const restored = pendingRestoreRef.current;
    if (!restored || !currentUser || isDataLoading) return;
    pendingRestoreRef.current = null;
    // Only auto-clear when the live cart is still the UNTOUCHED mirror:
    // items added during the data-sweep window must survive it, not be
    // wiped with the mirrored lines (audit 055).
    const cartUntouched = orderItems
      && sameTally(tallyByVariant(orderItems), tallyByVariant(restored));
    if (cartUntouched && cartMirrorsOpenOrder(restored, appData.tableChecks, appData.tabs)) {
      clearOrder(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderItems, currentUser, isDataLoading, appData.tableChecks, appData.tabs]);

  const value: OrderContextType = {
    orderItems,
    setOrderItems,
    isLoadingOrderSession,
    setIsLoadingOrderSession,
    activeTab,
    setActiveTab,
    activeTableCheck,
    setActiveTableCheck,
    handleAddToCart,
    handleUpdateQuantity,
    clearOrder
  };

  return (
    <OrderContext.Provider value={value}>
      {children}
    </OrderContext.Provider>
  );
};

export const useOrderContext = () => {
  const { t } = useTranslation();
  const context = useContext(OrderContext);
  if (context === undefined) {
    throw new Error(t('orderContext.contextError'));
  }
  return context;
};