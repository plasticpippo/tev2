import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Tab } from '@shared/types';
import { addMoney, multiplyMoney } from '../../utils/money';
import { formatCurrency, formatElapsed } from '../../utils/formatting';
import { renameTab } from '../../services/transactionService';
import { useToast } from '../../contexts/ToastContext';
import { FormModal } from '../ui/FormModal';
import { VKeyboardInput } from '../VKeyboardInput';

// BarTabsView renders the "Bar" pseudo-room of the floor plan: one full-width
// row per open bar tab (a vertical list keeps names and buttons readable even
// with many tabs), with LOAD per card (loads the tab into the POS cart;
// disabled for empty tabs), TRANSFER (MoveItemsModal), RENAME (bug 009: the
// PUT /api/tabs/:id handler existed with no UI reaching it) and — when wired
// via onAddToTab + cartHasItems — ADD-TO-TAB, which appends the standing cart to
// the tab (lets an empty tab gain items) and — via onCloseTab — CLOSE, which
// voids an EMPTY tab (the only manual cleanup for tabs that can never be
// loaded under D4; non-empty tabs close by payment or by transferring all
// items away). Pay = Load then Payment from the POS.
// '+ Open New Tab' asks for an optional name before creating (blank -> the
// server auto-numbers it). The list has client-side search + sort (tabs are
// already in memory).

interface BarTabsViewProps {
  tabs: Tab[];
  // Loads the tab into the POS cart (TabManagementContext.handleLoadTab).
  onLoadTab: (tab: Tab) => void;
  // Opens the shared MoveItemsModal for the tab.
  onMoveTab: (tab: Tab) => void;
  onCreateTab: (name?: string) => Promise<void>;
  // Add-to-Tab: appends the standing cart to the tab
  // (TabManagementContext.handleAddToTab). Optional: callers without a cart
  // wiring (FloorPlanView) omit it and the button never renders.
  onAddToTab?: (tab: Tab) => void;
  // True when the POS cart holds items — with an empty cart there is nothing to add.
  cartHasItems?: boolean;
  // The tab currently loaded in the cart: the loaded cart IS that tab's
  // contents, so adding it back would double the order.
  activeTabId?: number | null;
  // Voids (deletes) an EMPTY tab — TabManagementContext.handleCloseTab.
  // Optional; the button only renders for tabs with no items.
  onCloseTab?: (tab: Tab) => void;
}

type SortMode = 'newest' | 'oldest' | 'name' | 'amount';

function tabTotal(items: Tab['items']): number {
  return items.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0);
}

function minutesSince(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
}

export const BarTabsView: React.FC<BarTabsViewProps> = ({
  tabs, onLoadTab, onMoveTab, onCreateTab,
  onAddToTab, cartHasItems = false, activeTabId = null, onCloseTab,
}) => {
  const { t } = useTranslation(['pos', 'common']);
  const { addToast } = useToast();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortMode>('newest');
  // Rename form (bug 009): opens pre-filled on the card's Rename button.
  const [renamingTab, setRenamingTab] = useState<Tab | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  const visibleTabs = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? tabs.filter(tab => tab.name.toLowerCase().includes(q)) : tabs;
    const sorted = [...filtered];
    if (sort === 'newest') sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else if (sort === 'oldest') sorted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    else if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name));
    else sorted.sort((a, b) => tabTotal(b.items) - tabTotal(a.items));
    return sorted;
  }, [tabs, query, sort]);

  const closeDialog = () => {
    setCreating(false);
    setNewName('');
  };

  const confirmCreate = async () => {
    await onCreateTab(newName);
    closeDialog();
  };

  const closeRename = () => {
    setRenamingTab(null);
    setRenameValue('');
    setSavingRename(false);
  };

  const confirmRename = async () => {
    if (!renamingTab) return;
    const name = renameValue.trim();
    // The backend 400s on empty names; skip the round-trip.
    if (!name) return;
    setSavingRename(true);
    try {
      // Service calls notifyUpdates() on success -> GlobalDataContext
      // refetches, so the tabs list (and the card) refresh on their own.
      await renameTab(renamingTab.id, name, renamingTab.version);
      closeRename();
    } catch (error) {
      // Server errors arrive localized (Accept-Language); keep the form open.
      addToast(error instanceof Error ? error.message : t('common:messages.operationFailed'), 'error', 5000);
      setSavingRename(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4">
      <button
        onClick={() => setCreating(true)}
        className="mb-4 bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold
                   text-base px-4 py-3 rounded-xl transition min-h-14"
      >
        + {t('pos:floorPlan.openNewTab')}
      </button>

      {creating && (
        <div className="mb-4 bg-slate-900 border border-slate-700 rounded-xl p-3 flex flex-col gap-3">
          <VKeyboardInput
            k-type="full"
            type="text"
            maxLength={100}
            autoFocus
            value={newName}
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void confirmCreate(); }}
            placeholder={t('pos:floorPlan.namePlaceholder')}
            className="w-full p-3 bg-slate-900 border border-slate-700 rounded-md text-white"
          />
          <div className="flex gap-2">
            <button
              onClick={() => void confirmCreate()}
              className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-4 py-2 rounded-lg text-sm min-h-11"
            >
              {t('common:buttons.confirm')}
            </button>
            <button
              onClick={closeDialog}
              className="flex-1 bg-slate-700 hover:bg-slate-600 text-white px-4 py-2 rounded-lg text-sm min-h-11"
            >
              {t('common:buttons.cancel')}
            </button>
          </div>
        </div>
      )}

      <div className="mb-4 flex gap-2">
        <VKeyboardInput
          k-type="full"
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={t('pos:floorPlan.searchTabs')}
          className="flex-grow p-3 bg-slate-900 border border-slate-700 rounded-md text-white"
        />
        <select
          value={sort}
          onChange={e => setSort(e.target.value as SortMode)}
          aria-label={t('pos:floorPlan.sortTabs')}
          className="p-3 bg-slate-900 border border-slate-700 rounded-md text-white text-sm min-h-11"
        >
          <option value="newest">{t('pos:floorPlan.sortNewest')}</option>
          <option value="oldest">{t('pos:floorPlan.sortOldest')}</option>
          <option value="name">{t('pos:floorPlan.sortName')}</option>
          <option value="amount">{t('pos:floorPlan.sortAmount')}</option>
        </select>
      </div>

      {tabs.length === 0 ? (
        <p className="text-slate-400 text-center py-10">{t('pos:floorPlan.noOpenTabs')}</p>
      ) : visibleTabs.length === 0 ? (
        <p className="text-slate-400 text-center py-10">{t('pos:floorPlan.searchNoMatch')}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {visibleTabs.map(tab => {
            const total = tabTotal(tab.items);
            return (
              <div
                key={tab.id}
                className={`bg-slate-900 border rounded-xl p-3 flex items-center gap-3 ${
                  // Bug 006b: the tab loaded in the cart gets the app's amber
                  // selected treatment so staff can tell it apart at a glance.
                  tab.id === activeTabId ? 'border-amber-400 ring-2 ring-amber-400' : 'border-slate-700'
                }`}
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline min-w-0">
                    <span className="font-semibold text-white truncate">{tab.name}</span>
                    <span className="text-sm font-semibold text-amber-400 ml-2 flex-shrink-0">{formatCurrency(total)}</span>
                  </div>
                  <div className="text-xs text-slate-400 truncate">
                    {tab.items.length === 0
                      ? t('pos:floorPanel.emptyCheck')
                      : t('pos:floorPanel.itemCount', { count: tab.items.length })}
                    {' · '}
                    {formatElapsed(minutesSince(tab.createdAt))}
                  </div>
                </div>

                <div className="flex-shrink-0 flex gap-2 overflow-x-auto">
                  <button
                    onClick={() => onLoadTab(tab)}
                    disabled={tab.items.length === 0}
                    aria-disabled={tab.items.length === 0}
                    className="bg-sky-700 hover:bg-sky-600 text-white font-bold px-3 py-2 text-xs rounded-lg
                               min-h-11 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {t('pos:floorPanel.load')}
                  </button>
                  {onAddToTab && cartHasItems && (
                    <button
                      onClick={() => onAddToTab(tab)}
                      disabled={tab.id === activeTabId}
                      aria-disabled={tab.id === activeTabId}
                      title={tab.id === activeTabId ? t('pos:floorPanel.addToTabActive') : undefined}
                      className="bg-emerald-700 hover:bg-emerald-600 text-white font-bold px-3 py-2 text-xs rounded-lg
                                 min-h-11 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t('pos:floorPanel.addToTab')}
                    </button>
                  )}
                  <button
                    onClick={() => onMoveTab(tab)}
                    className="bg-purple-700 hover:bg-purple-600 text-white font-bold px-3 py-2 text-xs rounded-lg min-h-11"
                  >
                    {t('pos:floorPanel.transfer')}
                  </button>
                  <button
                    onClick={() => { setRenamingTab(tab); setRenameValue(tab.name); }}
                    className="bg-indigo-700 hover:bg-indigo-600 text-white font-bold px-3 py-2 text-xs rounded-lg min-h-11"
                  >
                    {t('pos:tabs.rename')}
                  </button>
                  {onCloseTab && tab.items.length === 0 && (
                    <button
                      onClick={() => onCloseTab(tab)}
                      className="bg-red-900 hover:bg-red-800 text-white font-bold px-3 py-2 text-xs rounded-lg min-h-11"
                    >
                      {t('common:buttons.close')}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Rename dialog (bug 009): FormModal pattern — one name input, Save
          (common:buttons.save) / Cancel built into FormModal's footer. */}
      {renamingTab && (
        <FormModal
          title={t('pos:tabs.renameTitle')}
          onSubmit={() => void confirmRename()}
          onClose={closeRename}
          submitting={savingRename}
          maxWidth="xs"
        >
          <VKeyboardInput
            k-type="full"
            type="text"
            maxLength={100}
            autoFocus
            value={renameValue}
            onChange={e => setRenameValue(e.target.value)}
            placeholder={t('pos:floorPlan.namePlaceholder')}
            className="w-full p-3 bg-slate-900 border border-slate-700 rounded-md text-white"
          />
        </FormModal>
      )}
    </div>
  );
};
