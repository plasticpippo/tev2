import React from 'react';
import { useTranslation } from 'react-i18next';
import type { Tab } from '@shared/types';
import { addMoney, multiplyMoney } from '../../utils/money';

// BarTabsView renders the "Bar" pseudo-room of the floor plan: one full-width
// row per open bar tab (a vertical list keeps names and buttons readable even
// with many tabs), with the exact same anatomy and actions as a table check
// card (Pay / Add items / Move / Edit items / Close) so tabs and checks read
// as one concept — "open orders". Creating a tab needs zero typing (the
// server auto-names it); "Edit items" opens the shared EditItemsModal for
// at-a-glance item adjustments and renaming.

interface BarTabsViewProps {
  tabs: Tab[];
  onPayTab: (tabId: number) => Promise<void>;
  onAddToTab: (tabId: number) => Promise<void>;
  onMoveTab: (tab: Tab) => void;
  onEditTab: (tab: Tab) => void;
  onCloseTab: (tabId: number) => Promise<void>;
  onCreateTab: () => Promise<void>;
}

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

  return (
    <div className="h-full overflow-y-auto p-4">
      <button
        onClick={onCreateTab}
        className="mb-4 bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold
                   text-base px-4 py-3 rounded-xl transition min-h-14"
      >
        + {t('pos:floorPlan.openNewTab')}
      </button>

      {tabs.length === 0 ? (
        <p className="text-slate-400 text-center py-10">{t('pos:floorPlan.noOpenTabs')}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {tabs.map(tab => {
            const total = tabTotal(tab.items);
            return (
              <div key={tab.id} className="bg-slate-900 border border-slate-700 rounded-xl p-3 flex flex-col">
                <div className="flex items-baseline justify-between mb-1">
                  <span className="font-semibold text-white truncate">{tab.name}</span>
                  <span className="text-sm font-semibold text-amber-400 ml-2">€{total.toFixed(2)}</span>
                </div>
                <div className="text-xs text-slate-400 mb-2">
                  {tab.items.length === 0
                    ? t('pos:floorPanel.emptyCheck')
                    : t('pos:floorPanel.itemCount', { count: tab.items.length })}
                  {' · '}
                  {t('pos:floorPanel.seatedFor', { count: minutesSince(tab.createdAt) })}
                </div>

                <div className="flex flex-wrap gap-2 mt-auto">
                  <button
                    onClick={() => onPayTab(tab.id)}
                    className="bg-amber-500 hover:bg-amber-400 text-slate-900 font-bold px-4 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.pay')} €{total.toFixed(2)}
                  </button>
                  <button
                    onClick={() => onAddToTab(tab.id)}
                    className="bg-emerald-700 hover:bg-emerald-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.addCart')}
                  </button>
                  {tab.items.length > 0 && (
                    <button
                      onClick={() => onMoveTab(tab)}
                      className="bg-purple-700 hover:bg-purple-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                    >
                      {t('pos:floorPanel.move')}
                    </button>
                  )}
                  <button
                    onClick={() => onEditTab(tab)}
                    className="bg-sky-700 hover:bg-sky-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.editItems')}
                  </button>
                  {tab.items.length === 0 && (
                    <button
                      onClick={() => onCloseTab(tab.id)}
                      className="bg-slate-700 hover:bg-slate-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                    >
                      {t('pos:floorPanel.closeCheck')}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
