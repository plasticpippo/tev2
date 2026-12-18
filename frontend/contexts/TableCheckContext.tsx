import React, { createContext, useContext, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, TableCheck } from '../../shared/types';
import * as api from '../services/apiService';
import type { PayTableOrderPayload } from '../services/tableCheckService';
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
  // Load an existing check into the cart (mirrors "Load Tab"). Returns false
  // (with a user-visible toast) when the check is missing from the local data
  // (closed on another terminal, deleted after a transfer), has no items, or
  // its session could not be persisted — callers must not open the payment
  // modal in those cases.
  handleLoadCheck: (checkId: string) => Promise<boolean>;
  // Persist the current cart contents into the active check (mirrors "Save Tab").
  // Additions go through the server-side append endpoint — the PUT full-replace
  // path is gone (one-order-per-table + concurrent terminals made a blind
  // item replace unsafe).
  handleSaveCheck: () => Promise<void>;
  // Add the current cart items into an existing check (mirrors "Add to Tab").
  handleAddToCheck: (checkId: string) => Promise<void>;
  // Settle part of a table order (split payment): POST /:id/pay with the
  // covered items and/or amount. Returns the updated order, or null on failure
  // (the error is toasted here).
  handlePayOrderItems: (checkId: string, payload: PayTableOrderPayload) => Promise<TableCheck | null>;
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

  // Synchronous in-flight guard for Add-to-Check: set before any await so a
  // second click while the save/session calls are pending is a no-op. Without
  // it the 409-retry path refetches the check (already containing the cart)
  // and merges the items a second time (double charge).
  const addToCheckInFlight = useRef(false);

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
    if (!check) {
      addToast(t('tableChecks.loadFailed'), 'error', 5000);
      return false;
    }
    if (check.items.length === 0) {
      addToast(t('tableChecks.loadEmpty'), 'info', 5000);
      return false;
    }
    // Loading replaces the current cart — confirm when it holds items that do
    // not belong to this check instead of discarding them silently.
    if (orderItems.length > 0 && activeTableCheck?.id !== checkId) {
      if (!window.confirm(t('tableChecks.loadConfirmReplace'))) {
        return false;
      }
    }
    // Fix items without names when loading a check; sanitize the tax rate so a
    // NaN/undefined value can't poison the payment totals (mirrors the
    // session-restore path in OrderContext).
    const correctedItems = check.items.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId }),
      effectiveTaxRate: Number(item.effectiveTaxRate) || 0,
    }));

    // Persist immediately so the order session matches (same rationale as Load Tab)
    // — and before mutating the cart, so a failed save replaces nothing. The
    // backend rejects the payment with a 500 when no matching session exists.
    try {
      await api.saveOrderSession(correctedItems);
    } catch (error) {
      console.error('Failed to save order session for loaded check:', error);
      addToast(t('orderContext.sessionSaveFailed'), 'error', 5000);
      return false;
    }
    setOrderItems(correctedItems);
    setActiveTableCheck(check);
    setActiveTab(null); // mutual exclusion: loading a check clears any active tab
    return true;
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
    if (orderItems.length === 0) return;

    try {
      // Server-side append (same path as handleAddToCheck): the backend merges
      // by variantId in one DB transaction, so a save can never wipe items
      // another terminal added between load and save. Item removals/renames go
      // through the Edit-items modal (handleUpdateCheck PUT).
      const saved = await api.appendTableCheckItems(activeTableCheck.id, orderItems);
      setActiveTableCheck(saved); // keep local version in sync with the server
      clearOrder(false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.updateFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to save table check:', error);
    }
  };

  // Split payment: POST /:id/pay. The response's updated order becomes the
  // authoritative local state (remaining items, payments[], possibly paid).
  const handlePayOrderItems: TableCheckContextType['handlePayOrderItems'] = async (checkId, payload) => {
    try {
      const result = await api.payTableOrder(checkId, payload);
      const saved = result.order;
      // T4: the /pay response carries the issued receipt — surface it instead
      // of issuing silently (same copy PaymentContext uses for cart payments).
      if (result.receipt) {
        const r = result.receipt;
        if (r.status === 'queued' || r.status === 'draft') {
          addToast(t(r.status === 'queued' ? 'paymentContext.paymentSuccessReceiptQueued' : 'paymentContext.paymentSuccessReceiptDraft'), 'info', 7000);
        } else {
          addToast(
            t('paymentContext.paymentSuccessWithDocument', {
              documentType: t('paymentContext.documentTypeReceipt'),
              documentNumber: r.number || '',
            }),
            'success',
            7000
          );
        }
      } else if (payload.issueReceipt !== false) {
        // Payment stood but the receipt was not issued — warn like the cart
        // path (PaymentContext) so nobody believes it printed.
        addToast(t('paymentContext.paymentSuccessReceiptError'), 'warning', 8000);
      }
      const existing = appData.tableChecks.find(c => c.id === checkId);
      if (existing) {
        // Keep the cached list coherent until the next fetchData sweep lands.
        existing.items = saved.items;
        existing.payments = saved.payments ?? null;
        existing.status = saved.status;
        existing.version = saved.version;
      }
      if (activeTableCheck?.id === checkId) setActiveTableCheck(saved);
      return saved;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('tableChecks.updateFailed');
      addToast(errorMessage, 'error', 5000);
      console.error('Failed to pay table order items:', error);
      return null;
    }
  };

  const handleAddToCheck = async (checkId: string) => {
    // Guard BEFORE any await: a second click during the in-flight save/session
    // calls would merge the cart into the check a second time (double charge).
    if (addToCheckInFlight.current) return;
    const check = appData.tableChecks.find(c => c.id === checkId);
    if (!check || orderItems.length === 0 || !currentUser) return;
    addToCheckInFlight.current = true;
    const correctedOrderItems = orderItems.map(item => ({
      ...item,
      name: item.name && item.name.trim() !== '' ? item.name : t('tabManagementContext.itemFallbackName', { variantId: item.variantId })
    }));

    try {
      // Server-side append (POST /api/table-checks/:id/items): the backend
      // merges by variantId inside one DB transaction, immune to the
      // lost-update race a blind PUT full-replace has between terminals. The
      // returned check carries the authoritative merged items + version, so
      // no client-side merge or 409-retry is needed on this path.
      const saved = await api.appendTableCheckItems(check.id, correctedOrderItems);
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
    } finally {
      addToCheckInFlight.current = false;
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
    handlePayOrderItems,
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
