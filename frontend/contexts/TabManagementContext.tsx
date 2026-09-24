import React, { createContext, useContext, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, Tab } from '@shared/types';
import * as api from '../services/apiService';
import { useToast } from './ToastContext';
import { useSessionContext } from './SessionContext';
import { useOrderContext } from './OrderContext';
import { useGlobalDataContext } from './GlobalDataContext';

interface TabManagementContextType {
  // Create a tab. The name is optional: when omitted the server auto-numbers
  // it ("Tab N"), so opening a tab never requires typing. When items are
  // passed (auto-send from TablesTabsModal with a standing cart), the cart is
  // appended onto the new tab via POST /api/tabs/:id/items and the cart is
  // cleared; an append failure leaves the tab open and the cart intact.
  handleCreateTab: (name?: string, items?: OrderItem[]) => Promise<boolean>;
  handleAddToTab: (tabId: number) => Promise<void>;
  // Load a tab into the cart. Returns false (with a user-visible toast) when
  // the tab is missing from the local data, has no items, or its session could
  // not be persisted — callers must not open the payment modal in those cases.
  handleLoadTab: (tabId: number) => Promise<boolean>;
  handleSaveTab: () => Promise<void>;
  // Voids (deletes) a tab regardless of item count; server refresh + toasts.
  handleCloseTab: (tabId: number) => Promise<void>;
  // At-a-glance edit from the floor plan: rename + replace items in one PUT.
  handleUpdateTab: (tabId: number, changes: { name: string; items: OrderItem[] }) => Promise<Tab | null>;
}

const TabManagementContext = createContext<TabManagementContextType | undefined>(undefined);

interface TabManagementProviderProps {
  children: React.ReactNode;
}

export const TabManagementProvider: React.FC<TabManagementProviderProps> = ({ children }) => {
  const { t } = useTranslation();
  const { currentUser, assignedTillId } = useSessionContext();
  const { orderItems, setOrderItems, clearOrder, activeTab, setActiveTab, setActiveTableCheck } = useOrderContext();
  const { appData, currentTillName } = useGlobalDataContext();
  const { addToast } = useToast();

  // Synchronous in-flight guard for Add-to-Tab: set before any await so a
  // second click while the save/session calls are pending is a no-op. Without
  // it the cart items are merged into the tab twice (double charge).
  const addToTabInFlight = useRef(false);

  // Returns true on success, false on failure (already toasted) — callers use
  // it to auto-close (e.g. TablesTabsModal after seeding the tab with a cart).
  const handleCreateTab = async (name?: string, items?: OrderItem[]): Promise<boolean> => {
    if (!assignedTillId) return false;
    try {
      const created = await api.saveTab({
        name: name && name.trim() ? name.trim() : undefined,
        items: [],
        tillId: assignedTillId,
        tillName: currentTillName,
        createdAt: new Date().toISOString()
      });
      // Cart auto-send: seed the fresh tab with the standing cart (same
      // server-side append the Add-to-Tab path uses) and clear the cart.
      if (items && items.length > 0 && currentUser) {
        const correctedItems = items.map(item => ({
          ...item,
          name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
        }));
        try {
          await api.appendTabItems(created.id, correctedItems);
          clearOrder(false);
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : t('tabs.addFailed');
          addToast(errorMessage, 'error', 5000);
          console.error('Failed to add items to new tab:', error);
          return false; // append failed: cart intact, caller must NOT auto-close
        }
      }
      return true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tabs.createFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to create tab:', error);
    }
    return false;
  };
  
  const handleAddToTab = async (tabId: number) => {
    // Guard BEFORE any await: a second click during the in-flight save/session
    // calls would merge the cart into the tab a second time (double charge).
    if (addToTabInFlight.current) return;
    // The loaded cart IS this tab's contents (loading a tab puts it in the
    // cart); appending the cart back onto the same tab doubles the order, so
    // adding to the active tab is a no-op. FloorPlanView also renders an
    // Add-to-Tab path, hence the guard here in the shared handler.
    if (activeTab?.id === tabId) return;
    const tab = appData.tabs.find(t => t.id === tabId);
    if (!tab || orderItems.length === 0 || !currentUser) return;
    addToTabInFlight.current = true;
    // Fix items without names when adding to a tab
    const correctedOrderItems = orderItems.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));
    try {
      // Server-side append (POST /api/tabs/:id/items): the backend merges by
      // variantId inside one DB transaction, immune to the lost-update race a
      // blind PUT full-replace has between terminals. The returned tab carries
      // the authoritative merged items + version.
      const saved = await api.appendTabItems(tab.id, correctedOrderItems);
      if (activeTab?.id === saved.id) {
        setActiveTab(saved); // keep local version in sync with the server
      }

      // Update order session status to assign-tab when adding to a tab
      const result = await api.updateOrderSessionStatus('assign-tab');
      if (!result) {
        console.warn(t('tabManagementContext.orderSessionAssignTabFailed'));
        addToast(t('tabManagementContext.orderSessionAssignTabFailed'), 'error', 5000);
      }

      clearOrder(false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tabs.addFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to add to tab:', error);
    } finally {
      addToTabInFlight.current = false;
    }
  };
  
  const handleLoadTab = async (tabId: number) => {
    const tab = appData.tabs.find(t => t.id === tabId);
    if (!tab) {
      addToast(t('tabs.loadFailed'), 'error', 5000);
      return false;
    }
    if (tab.items.length === 0) {
      addToast(t('tabManagementContext.loadEmpty'), 'info', 5000);
      return false;
    }
    // Loading replaces the current cart — confirm when it holds items that do
    // not belong to this tab instead of discarding them silently.
    if (orderItems.length > 0 && activeTab?.id !== tabId) {
      if (!window.confirm(t('tabManagementContext.loadConfirmReplace'))) {
        return false;
      }
    }
    // Fix items without names when loading a tab; sanitize the tax rate so a
    // NaN/undefined value can't poison the payment totals (mirrors the
    // session-restore path in OrderContext).
    const correctedItems = tab.items.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId }),
      effectiveTaxRate: Number(item.effectiveTaxRate) || 0,
    }));

    // Immediately persist the order session so the backend has an active
    // session with the tab items. Without this the autosave debounce (500ms)
    // leaves a window where the backend has no matching session, causing
    // payment processing to fail with a 500 error. Persist before mutating the
    // cart so a failed save replaces nothing.
    try {
      await api.saveOrderSession(correctedItems);
    } catch (error) {
      console.error('Failed to save order session for loaded tab:', error);
      addToast(t('orderContext.sessionSaveFailed'), 'error', 5000);
      return false;
    }
    setOrderItems(correctedItems);
    setActiveTab(tab);
    setActiveTableCheck(null); // mutual exclusion: loading a tab clears any active check
    return true;
  };
  
  const handleSaveTab = async () => {
    if (!activeTab) return;
    // Fix items without names when saving a tab
    const correctedItems = orderItems.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));

    try {
      await api.saveTab({ ...activeTab, items: correctedItems });
      clearOrder(false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tabs.saveFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to save tab:', error);
    }
  };
  
  const handleCloseTab = async (tabId: number) => {
    const tab = appData.tabs.find(t => t.id === tabId);
    if (!tab) return;
    try {
      await api.deleteTab(tabId);
      // Voiding the loaded tab must also drop the cart + banner, or Save Tab
      // would resurrect the voided content (F2, e2e tab-cards-2btn).
      if (activeTab?.id === tabId) clearOrder(false);
      addToast(t('tabs.tabClosed'), 'success', 3000);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tabs.deleteFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to close tab:', error);
    }
  };
  
  // At-a-glance edit (rename + full item list replace), retrying once on an
  // optimistic-lock conflict by refetching fresh versions. Tabs have no
  // get-by-id service call, so the conflict retry refetches the whole list.
  // The 409 duplicate-name error must NOT be retried — its message
  // ("already exists" / "Esiste già") matches neither conflict variant.
  const handleUpdateTab: TabManagementContextType['handleUpdateTab'] = async (tabId, changes) => {
    const tab = appData.tabs.find(t => t.id === tabId);
    if (!tab) return null;
    const correctedItems = changes.items.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));

    const attempt = (base: Tab) =>
      api.saveTab({ ...base, name: changes.name.trim(), items: correctedItems });

    try {
      let saved: Tab;
      try {
        saved = await attempt(tab);
      } catch (error) {
        const isConflict =
          error instanceof Error && /conflict|modified by another|modificato da un altro/i.test(error.message);
        if (!isConflict) throw error;
        const fresh = (await api.getTabs()).find(t => t.id === tabId);
        if (!fresh) throw error;
        saved = await attempt(fresh);
      }
      // Keep a loaded cart in sync when the edited tab is the active one.
      if (activeTab?.id === saved.id) {
        setActiveTab(saved);
        setOrderItems(saved.items.map(i => ({ ...i })));
      }
      addToast(t('tabs.tabUpdated'), 'success', 3000);
      return saved;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tabs.updateFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to update tab:', error);
      return null;
    }
  };

  const value: TabManagementContextType = {
    handleCreateTab,
    handleAddToTab,
    handleLoadTab,
    handleSaveTab,
    handleCloseTab,
    handleUpdateTab
  };

  return (
    <TabManagementContext.Provider value={value}>
      {children}
    </TabManagementContext.Provider>
  );
};

export const useTabManagementContext = () => {
  const context = useContext(TabManagementContext);
  if (context === undefined) {
    throw new Error('useTabManagementContext must be used within a TabManagementProvider');
  }
  return context;
};
