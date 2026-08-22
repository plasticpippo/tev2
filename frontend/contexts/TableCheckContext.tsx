import React, { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, TableCheck } from '../../shared/types';
import * as api from '../services/apiService';
import { useToast } from './ToastContext';
import { useSessionContext } from './SessionContext';
import { useOrderContext } from './OrderContext';
import { useGlobalDataContext } from './GlobalDataContext';

// TableCheckContext is the table-service equivalent of TabManagementContext.
// It manages open orders ("checks") attached to restaurant tables — fully
// independent of tabs. The only link to tabs is the explicit transfer operation
// (handleTransfer), which moves items between a check and a tab.

interface TableCheckContextType {
  // Create a new open check on a table; loads it into the cart as activeTableCheck.
  handleCreateCheck: (tableId: string, name?: string) => Promise<void>;
  // Load an existing check into the cart (mirrors "Load Tab").
  handleLoadCheck: (checkId: string) => Promise<void>;
  // Persist the current cart contents into the active check (mirrors "Save Tab").
  handleSaveCheck: () => Promise<void>;
  // Add the current cart items into an existing check (mirrors "Add to Tab").
  handleAddToCheck: (checkId: string) => Promise<void>;
  // Close/delete an empty check (admin path handled server-side).
  handleCloseCheck: (checkId: string) => Promise<void>;
  // Mark a single check as bill_requested.
  handleRequestBill: (checkId: string) => Promise<void>;
  // Move items from a check to a tab (existing or new), or vice-versa.
  handleTransfer: (
    source: { kind: 'check' | 'tab'; id: string | number },
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => Promise<void>;
  // At-a-glance edit from the floor plan: rename + replace items in one PUT.
  handleUpdateCheck: (checkId: string, changes: { name: string; items: OrderItem[] }) => Promise<TableCheck | null>;
}

const TableCheckContext = createContext<TableCheckContextType | undefined>(undefined);

interface TableCheckProviderProps {
  children: React.ReactNode;
}

export const TableCheckProvider: React.FC<TableCheckProviderProps> = ({ children }) => {
  const { t } = useTranslation();
  const { currentUser, assignedTillId } = useSessionContext();
  const { orderItems, setOrderItems, clearOrder, activeTableCheck, setActiveTableCheck, setActiveTab } = useOrderContext();
  const { appData, currentTillName } = useGlobalDataContext();
  const { addToast } = useToast();

  const handleCreateCheck = async (tableId: string, name?: string) => {
    if (!assignedTillId) return;
    try {
      const created = await api.saveTableCheck({
        tableId,
        name,
        items: [],
        status: 'open',
        tillId: assignedTillId,
        tillName: currentTillName,
      });
      setActiveTableCheck(created);
      setActiveTab(null); // mutual exclusion: a check and a tab cannot both be active
      setOrderItems([]);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.createFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to create table check:', error);
    }
  };

  const handleLoadCheck = async (checkId: string) => {
    const check = appData.tableChecks.find(c => c.id === checkId);
    if (!check) return;
    // Fix items without names when loading a check
    const correctedItems = check.items.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));
    setOrderItems(correctedItems);
    setActiveTableCheck(check);
    setActiveTab(null); // mutual exclusion: loading a check clears any active tab

    // Persist immediately so the order session matches (same rationale as Load Tab).
    try {
      await api.saveOrderSession(correctedItems);
    } catch (error) {
      console.error('Failed to save order session for loaded check:', error);
    }
  };

  // Save a check, retrying once on an optimistic-lock conflict (HTTP 409) by
  // refetching the latest version and re-applying the transform. Returns the
  // saved check (with the new version) or throws. The conflict message comes
  // from the backend already translated, so match both English and Italian.
  const saveCheckWithRetry = async (
    base: TableCheck,
    apply: (current: TableCheck) => TableCheck
  ): Promise<TableCheck> => {
    const attempt = async (check: TableCheck): Promise<TableCheck> =>
      api.saveTableCheck(apply(check));

    try {
      return await attempt(base);
    } catch (error) {
      // A 409 means the cached version was stale. Refetch and retry once.
      const isConflict =
        error instanceof Error && /conflict|modified by another|modificato da un altro/i.test(error.message);
      if (!isConflict) throw error;
      const fresh = await api.getTableCheck(base.id);
      return await attempt(fresh);
    }
  };

  const handleSaveCheck = async () => {
    if (!activeTableCheck) return;

    try {
      const saved = await saveCheckWithRetry(activeTableCheck, (current) => ({
        ...current,
        items: orderItems.map(item => ({
          ...item,
          name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
        }))
      }));
      setActiveTableCheck(saved); // keep local version in sync with the server
      clearOrder(false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.updateFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to save table check:', error);
    }
  };

  // Merge new items into an existing item list immutably (no mutation of cached
  // appData objects). Matches by variantId, summing quantities.
  const mergeItems = (existing: OrderItem[], additions: OrderItem[]): OrderItem[] => {
    const merged = existing.map(i => ({ ...i }));
    additions.forEach(orderItem => {
      const idx = merged.findIndex(i => i.variantId === orderItem.variantId);
      if (idx > -1) {
        merged[idx] = { ...merged[idx], quantity: merged[idx].quantity + orderItem.quantity };
      } else {
        merged.push({ ...orderItem });
      }
    });
    return merged;
  };

  const handleAddToCheck = async (checkId: string) => {
    const check = appData.tableChecks.find(c => c.id === checkId);
    if (!check || orderItems.length === 0 || !currentUser) return;
    const correctedOrderItems = orderItems.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));

    try {
      const saved = await saveCheckWithRetry(check, (current) => ({
        ...current,
        items: mergeItems(current.items, correctedOrderItems)
      }));
      if (activeTableCheck?.id === saved.id) {
        setActiveTableCheck(saved); // keep local version in sync with the server
      }

      // Sync the order session like Add to Tab does.
      const result = await api.updateOrderSessionStatus('assign-tab');
      if (!result) {
        console.warn(t('tabManagementContext.orderSessionAssignTabFailed'));
      }

      clearOrder(false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.updateFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to add to table check:', error);
    }
  };

  const handleCloseCheck = async (checkId: string) => {
    const check = appData.tableChecks.find(c => c.id === checkId);
    if (!check) return;
    if (check.items.length > 0) {
      addToast(t('tableChecks.emptyCheck'), 'error', 3000);
      return;
    }
    try {
      await api.deleteTableCheck(checkId);
      addToast(t('tableChecks.checkClosed'), 'success', 3000);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.deleteFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to close table check:', error);
    }
  };

  const handleRequestBill = async (checkId: string) => {
    try {
      await api.requestCheckBill(checkId);
      addToast(t('tableChecks.billRequested'), 'success', 3000);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.billRequestFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to request bill for check:', error);
    }
  };

  const handleTransfer: TableCheckContextType['handleTransfer'] = async (source, destination, itemsToMove) => {
    if (!currentUser) return;
    const correctedItemsToMove = itemsToMove.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));

    // A new-tab destination (no id) carries the till info so the server can
    // create it; the name is optional (server auto-numbers when omitted).
    const destinationPayload =
      destination.kind === 'tab' && !destination.id
        ? { kind: 'tab' as const, newName: destination.newName, tillId: assignedTillId ?? undefined, tillName: currentTillName }
        : { kind: destination.kind, id: destination.id };

    try {
      await api.transferCheckItems(source, destinationPayload, correctedItemsToMove);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('pos:transfer.transferFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to transfer items:', error);
    }
  };

  const handleUpdateCheck: TableCheckContextType['handleUpdateCheck'] = async (checkId, changes) => {
    const check = appData.tableChecks.find(c => c.id === checkId);
    if (!check) return null;
    const correctedItems = changes.items.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));

    try {
      const saved = await saveCheckWithRetry(check, (current) => ({
        ...current,
        name: changes.name.trim(),
        items: correctedItems
      }));
      // Keep a loaded cart in sync when the edited check is the active one.
      if (activeTableCheck?.id === saved.id) {
        setActiveTableCheck(saved);
        setOrderItems(saved.items.map(i => ({ ...i })));
      }
      addToast(t('tableChecks.checkUpdated'), 'success', 3000);
      return saved;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.updateFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to update table check:', error);
      return null;
    }
  };

  const value: TableCheckContextType = {
    handleCreateCheck,
    handleLoadCheck,
    handleSaveCheck,
    handleAddToCheck,
    handleCloseCheck,
    handleRequestBill,
    handleTransfer,
    handleUpdateCheck,
  };

  return (
    <TableCheckContext.Provider value={value}>
      {children}
    </TableCheckContext.Provider>
  );
};

export const useTableCheckContext = () => {
  const context = useContext(TableCheckContext);
  if (context === undefined) {
    throw new Error('useTableCheckContext must be used within a TableCheckProvider');
  }
  return context;
};
