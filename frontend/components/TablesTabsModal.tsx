import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, Room, Table, TableCheck, Tab } from '../../shared/types';
import { addMoney, multiplyMoney } from '../utils/money';
import { formatCurrency } from '../utils/formatting';
import { FloorPlanView } from './floorplan/FloorPlanView';
import { BarTabsView } from './floorplan/BarTabsView';
import { MoveItemsModal, type MoveSource } from './floorplan/MoveItemsModal';
import { EditItemsModal, type EditOrderSource } from './floorplan/EditItemsModal';
import { useToast } from '../contexts/ToastContext';
import { useTabManagementContext } from '../contexts/TabManagementContext';
import { useOrderContext } from '../contexts/OrderContext';
import * as api from '../services/apiService';

// TablesTabsModal: the single table-service surface, opened by the POS's one
// "Tables & Tabs" button. Tables pane embeds the floor plan (its own room
// selector; the internal Bar pseudo-room is hidden — the Tabs pane replaces
// it); Tabs pane embeds BarTabsView. With a non-empty cart, tapping a table
// chip ARMS the send and the second tap of the same chip sends it (two-tap
// confirm, T5 — a stray tap must not bill a table): get-or-create the table's
// open order + server-side append (the exact flow SendToTableModal had, minus
// the picker), then the cart is cleared via onCartSent and the modal closes
// on success (stays open on failure). Empty-cart taps on a table with exactly
// one open check load that check into the POS and close the modal; zero or
// 2+ checks open the table's detail panel as before.

interface TablesTabsModalProps {
  isOpen: boolean;
  onClose: () => void;
  // Panes shown: both when tabs+tables are enabled, otherwise the single one.
  showTables: boolean;
  showTabs: boolean;
  tables: Table[];
  rooms: Room[];
  tableChecks: TableCheck[];
  tabs: Tab[];
  activeTableCheck: TableCheck | null;
  currentUserRole: string;
  // Session till stamped on the auto-send create (014) — matches handleCreateCheck.
  assignedTillId: number | null;
  currentTillName: string;
  onCreateCheck: (tableId: string, name?: string) => Promise<void>;
  // Returns null when the update failed (the context handler already toasted)
  onUpdateCheck: (checkId: string, changes: { name: string; items: OrderItem[] }) => Promise<TableCheck | null>;
  onSaveCheck: () => Promise<void>;
  onCloseCheck: (checkId: string) => Promise<void>;
  onRequestBill: (checkId: string) => Promise<void>;
  onPayCheck: (checkId: string) => Promise<void>;
  onTransfer: (
    source: { kind: 'check' | 'tab'; id: string | number },
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => Promise<void>;
  // Returns null when the update failed (the context handler already toasted)
  onUpdateTab: (tabId: number, changes: { name: string; items: OrderItem[] }) => Promise<Tab | null>;
  // Cart auto-send: non-empty cart = a table tap sends it (get-or-create the
  // table's open check, append items); onCartSent clears the cart.
  cartItems: OrderItem[];
  onCartSent: () => void;
  // Load an existing table check into the POS (empty-cart tap on a single-check table)
  onLoadCheck: (checkId: string) => Promise<boolean>;
  // Load a bar tab into the POS cart (tab Edit action)
  onLoadTab: (tabId: number) => Promise<boolean>;
  // Create a tab, optionally seeding it with the standing cart.
  onCreateTab: (name?: string, items?: OrderItem[]) => Promise<boolean>;
}

type Pane = 'tables' | 'tabs';

function orderTotal(items: OrderItem[]): number {
  return items.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0);
}

export const TablesTabsModal: React.FC<TablesTabsModalProps> = ({
  isOpen, onClose, showTables, showTabs,
  tables, rooms, tableChecks, tabs, activeTableCheck, currentUserRole,
  onCreateCheck, onUpdateCheck, onSaveCheck, onCloseCheck, onRequestBill,
  onPayCheck, onTransfer, onUpdateTab,
  cartItems, onCartSent, onCreateTab, onLoadCheck, onLoadTab,
  assignedTillId, currentTillName,
}) => {
  const { t } = useTranslation(['pos', 'common']);
  const { addToast } = useToast();
  // Add-to-Tab on tab cards (BarTabsView): the shared handler appends the
  // standing cart to the tab server-side and clears the cart; activeTab is
  // the tab currently loaded in the cart (its card's Add must be disabled).
  // Close-Tab (empty tabs only) voids a tab stuck open under the D4 grey-out.
  const { handleAddToTab, handleCloseTab } = useTabManagementContext();
  const { activeTab } = useOrderContext();
  const [pane, setPane] = useState<Pane>(showTables ? 'tables' : 'tabs');
  const [sendingTableId, setSendingTableId] = useState<string | null>(null);
  // Two-tap send confirm (T5): the table tile armed by the first tap — the
  // send fires only on a second tap of the SAME tile (window.confirm is
  // suppressed in kiosk WebViews, see OrderPanel.tsx:131).
  const [armedTableId, setArmedTableId] = useState<string | null>(null);
  const [moveSource, setMoveSource] = useState<MoveSource | null>(null);
  const [editSource, setEditSource] = useState<EditOrderSource | null>(null);

  // Hook order must not depend on isOpen: these memos feed the Move/Edit
  // modals rendered inside this component.
  const moveModalTabs = useMemo(
    () => (moveSource?.kind === 'tab' ? tabs.filter(tb => tb.id !== moveSource.id) : tabs),
    [tabs, moveSource]
  );
  const moveModalChecks = useMemo(
    () =>
      tableChecks.filter(
        c => c.status !== 'paid' && !(moveSource?.kind === 'check' && c.id === moveSource.id)
      ),
    [tableChecks, moveSource]
  );

  // A stale arm must not survive into the next open of the modal.
  useEffect(() => {
    if (!isOpen) setArmedTableId(null);
  }, [isOpen]);

  // 002: ESC closes the modal (same contract as ui/FormModal). Guarded: never
  // while a table send is in flight, and never while a nested child dialog
  // (Move/Edit items) is open — its own handler owns the keystroke, and
  // closing the parent under it would orphan the child dialog.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (sendingTableId || moveSource || editSource) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, sendingTableId, moveSource, editSource]);

  if (!isOpen) return null;

  const hasCart = cartItems.length > 0;

  // The armed tile's confirm copy: table name + the cart total being sent.
  const armedTable = armedTableId ? tables.find(tb => tb.id === armedTableId) ?? null : null;
  const armedConfirmLabel = armedTable
    ? t('pos:sendToTable.sendConfirm', { table: armedTable.name, total: formatCurrency(orderTotal(cartItems)) })
    : null;

  // Auto-send (tables pane): same two calls SendToTableModal made — the
  // backend get-or-creates the table's single open order, then the items are
  // Success: clear the cart, close the modal (F1: the send is done; the
  // refreshed table total is visible on the floor plan behind it).
  // Failure: toast, cart untouched, modal stays open. Returns true when it consumed the tap.
  const handleTablePress = (table: Table): boolean => {
    if (!hasCart || sendingTableId || table.status === 'unavailable') return false;
    // First tap only arms the tile (empty cart skips all of this and opens
    // the sheet as before); a different table re-arms instead of sending.
    if (armedTableId !== table.id) {
      setArmedTableId(table.id);
      return true;
    }
    // Second tap on the armed table: confirm consumed, send for real.
    setArmedTableId(null);
    const check = tableChecks.find(c => c.status !== 'paid' && c.tableId === table.id);
    setSendingTableId(table.id);
    (async () => {
      try {
        // Existing check: append straight to it — a PUT here would replace
        // items (the update handler treats a present items key as a full
        // replace) and silently wipe the table's order before the append.
        const order = check
          ? check
          : await api.saveTableCheck({
              tableId: table.id,
              items: [],
              status: 'open',
              // 014: without a till on the check, /pay records tillId 0 and
              // the sale vanishes from per-till closings/analytics — same
              // fields handleCreateCheck sends.
              ...(assignedTillId ? { tillId: assignedTillId, tillName: currentTillName } : {}),
            });
        const saved = await api.appendTableCheckItems(order.id, cartItems);
        onCartSent();
        addToast(
          t('pos:sendToTable.sent', { table: table.name, total: formatCurrency(orderTotal(saved.items)) }),
          'success',
          4000
        );
        onClose();
      } catch (error) {
        const message = error instanceof Error ? error.message : t('pos:sendToTable.sendFailed');
        addToast(message, 'error', 5000);
      } finally {
        setSendingTableId(null);
      }
    })();
    return true;
  };

  // Tabs pane glue (same as FloorPlanView's): route Move/Edit through the
  // shared modals via the transfer/update handlers.
  const handleMoveConfirm = async (
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => {
    if (!moveSource) return;
    const source = { kind: moveSource.kind, id: moveSource.id };
    setMoveSource(null);
    await onTransfer(source, destination, itemsToMove);
  };

  // Edit-items save. Tab sources are unreachable since F5 (Edit loads the tab
  // into the POS instead); the tab branch stays for type completeness — only
  // FloorPlanView's own check-edit path (kind 'check') routes through here.
  const handleEditSave = async (changes: { name: string; items: OrderItem[] }) => {
    if (!editSource) return;
    const src = editSource;
    if (src.kind === 'tab') {
      const saved = await onUpdateTab(src.id as number, changes);
      if (!saved) throw new Error('Tab update failed');
    } else {
      const saved = await onUpdateCheck(src.id as string, changes);
      if (!saved) throw new Error('Check update failed');
    }
    setEditSource(null);
  };

  const panes: { id: Pane; label: string }[] = [];
  if (showTables) panes.push({ id: 'tables', label: t('pos:tablesTabs.tablesTab') });
  if (showTabs) panes.push({ id: 'tabs', label: t('pos:tablesTabs.tabsTab') });

  return (
    <div className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 p-2 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('pos:tablesTabs.title')}
        className="bg-slate-800 rounded-lg shadow-xl w-full max-w-6xl h-[90vh] border border-slate-700 flex flex-col"
      >
        <div className="flex justify-between items-center gap-2 flex-shrink-0 p-4 pb-2">
          <div className="flex bg-slate-700 rounded-md overflow-hidden">
            {panes.map(p => (
              <button
                key={p.id}
                onClick={() => setPane(p.id)}
                aria-pressed={pane === p.id}
                className={`font-bold py-2 px-4 min-h-11 text-sm transition ${
                  pane === p.id ? 'bg-amber-600 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {hasCart && (
            <span className="text-sm font-bold text-green-400 mr-auto ml-3">
              {t('pos:sendToTable.cartTotal')}: {formatCurrency(orderTotal(cartItems))}
            </span>
          )}
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white text-3xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition"
            aria-label={t('common:buttons.close')}
          >
            &times;
          </button>
        </div>

        <div className="flex-1 overflow-hidden min-h-0 p-4 pt-0">
          {pane === 'tables' ? (
            <FloorPlanView
              tables={tables}
              rooms={rooms}
              tableChecks={tableChecks}
              tabs={tabs}
              activeTabId={activeTab?.id ?? null}
              activeTableCheck={activeTableCheck}
              currentUserRole={currentUserRole}
              onCreateCheck={onCreateCheck}
              onUpdateCheck={onUpdateCheck}
              onSaveCheck={onSaveCheck}
              onCloseCheck={onCloseCheck}
              onRequestBill={onRequestBill}
              onPayCheck={onPayCheck}
              onTransfer={onTransfer}
              onCreateTab={onCreateTab}
              onLoadTab={onLoadTab}
              onUpdateTab={onUpdateTab}
              tabsEnabled={false}
              hideBarSection
              onTablePress={handleTablePress}
              pressBusyTableId={sendingTableId}
              armedTableId={armedTableId}
              armedConfirmLabel={armedConfirmLabel}
              onTableLoadCheck={async checkId => { const ok = await onLoadCheck(checkId); if (ok) onClose(); return ok; }}
            />
          ) : (
            <BarTabsView
              tabs={tabs}
              onLoadTab={tab => { void (async () => { const ok = await onLoadTab(tab.id); if (ok) onClose(); })(); }}
              onMoveTab={tab => setMoveSource({ kind: 'tab', id: tab.id, name: tab.name, items: tab.items })}
              onCreateTab={async name => { const ok = await onCreateTab(name, cartItems); if (ok && cartItems.length > 0) onClose(); }}
              onAddToTab={tab => { void handleAddToTab(tab.id); }}
              onCloseTab={tab => { void handleCloseTab(tab.id); }}
              cartHasItems={hasCart}
              activeTabId={activeTab?.id ?? null}
            />
          )}
        </div>

      {moveSource && (
        <MoveItemsModal
          isOpen
          onClose={() => setMoveSource(null)}
          source={moveSource}
          tabs={moveModalTabs}
          tableChecks={moveModalChecks}
          tables={tables}
          onConfirm={handleMoveConfirm}
        />
      )}

      <EditItemsModal
        isOpen={editSource !== null}
        onClose={() => setEditSource(null)}
        source={editSource}
        onSave={handleEditSave}
      />
      </div>
    </div>
  );
};
