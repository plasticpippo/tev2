import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Tab } from '@shared/types';
import { addMoney, multiplyMoney } from '../../utils/money';
import { VKeyboardInput } from '../VKeyboardInput';

// BarTabsView renders the "Bar" pseudo-room of the floor plan: one full-width
// row per open bar tab (a vertical list keeps names and buttons readable even
// with many tabs), with the same actions as a table check card (Pay / Add
// items / Move / Edit items / Void). '+ Open New Tab' asks for an optional
// name before creating (blank -> the server auto-numbers it). The list has
// client-side search + sort (tabs are already in memory). Void asks for a
// window.confirm (same pattern as InventoryCountPanel) before deleting.
// Creating a tab with zero typing is still the fast path: Confirm on an empty
// input creates an auto-named tab.

interface BarTabsViewProps {
  tabs: Tab[];
  onPayTab: (tabId: number) => Promise<void>;
  onAddToTab: (tabId: number) => Promise<void>;
  onMoveTab: (tab: Tab) => void;
  onEditTab: (tab: Tab) => void;
  // Deletes the tab server-side and refreshes the list (context toasts errors).
  onCloseTab: (tabId: number) => Promise<void>;
  onCreateTab: (name?: string) => Promise<void>;
}

type SortMode = 'newest' | 'oldest' | 'name' | 'amount';

function tabTotal(items: Tab['items']): number {
  return items.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0);
}

function minutesSince(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
}

export const BarTabsView: React.FC<BarTabsViewProps> = ({
  tabs, onPayTab, onAddToTab, onMoveTab, onEditTab, onCloseTab, onCreateTab,
}) => {
  const { t } = useTranslation(['pos', 'common']);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortMode>('newest');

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

  const handleVoid = (tab: Tab) => {
    const total = tabTotal(tab.items);
    const message = tab.items.length > 0
      ? t('pos:floorPlan.voidConfirmItems', { name: tab.name, count: tab.items.length, total: total.toFixed(2) })
      : t('pos:floorPlan.voidConfirm', { name: tab.name });
    if (window.confirm(message)) {
      void onCloseTab(tab.id);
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
              <div key={tab.id} className="bg-slate-900 border border-slate-700 rounded-xl p-3 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline min-w-0">
                    <span className="font-semibold text-white truncate">{tab.name}</span>
                    <span className="text-sm font-semibold text-amber-400 ml-2 flex-shrink-0">€{total.toFixed(2)}</span>
                  </div>
                  <div className="text-xs text-slate-400 truncate">
                    {tab.items.length === 0
                      ? t('pos:floorPanel.emptyCheck')
                      : t('pos:floorPanel.itemCount', { count: tab.items.length })}
                    {' · '}
                    {t('pos:floorPanel.seatedFor', { count: minutesSince(tab.createdAt) })}
                  </div>
                </div>

                <div className="flex-shrink-0 flex gap-2 overflow-x-auto">
                  <button
                    onClick={() => onPayTab(tab.id)}
                    className="bg-amber-500 hover:bg-amber-400 text-slate-900 font-bold px-3 py-2 text-xs rounded-lg min-h-11"
                  >
                    {t('pos:floorPanel.pay')} €{total.toFixed(2)}
                  </button>
                  <button
                    onClick={() => onAddToTab(tab.id)}
                    className="bg-emerald-700 hover:bg-emerald-600 text-white px-3 py-2 text-xs rounded-lg min-h-11"
                  >
                    {t('pos:floorPanel.addCart')}
                  </button>
                  {tab.items.length > 0 && (
                    <button
                      onClick={() => onMoveTab(tab)}
                      className="bg-purple-700 hover:bg-purple-600 text-white px-3 py-2 text-xs rounded-lg min-h-11"
                    >
                      {t('pos:floorPanel.move')}
                    </button>
                  )}
                  <button
                    onClick={() => onEditTab(tab)}
                    className="bg-sky-700 hover:bg-sky-600 text-white px-3 py-2 text-xs rounded-lg min-h-11"
                  >
                    {t('pos:floorPanel.editItems')}
                  </button>
                  <button
                    onClick={() => handleVoid(tab)}
                    className="bg-red-700 hover:bg-red-600 text-white px-3 py-2 text-xs rounded-lg min-h-11"
                  >
                    {t('pos:floorPlan.void')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
