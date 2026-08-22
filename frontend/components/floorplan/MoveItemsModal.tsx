import React, { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { Tab, Table, TableCheck, OrderItem } from '@shared/types';
import { addMoney, multiplyMoney } from '../../utils/money';
import { VKeyboardInput } from '../VKeyboardInput';

// MoveItemsModal is the single "move items between open orders" dialog. It
// replaces the old near-duplicate pair (CheckTransferModal + TransferItemsModal)
// and supports every direction — check→tab, tab→check, check→check, tab→tab —
// because every destination routes through the version-guarded
// PUT /api/table-checks/transfer.

export interface MoveSource {
  kind: 'check' | 'tab';
  id: string | number;
  name: string;
  items: OrderItem[];
}

type Destination =
  | { kind: 'tab'; id: number }
  | { kind: 'check'; id: string }
  | { kind: 'new-tab' }
  | null;

interface MoveItemsModalProps {
  isOpen: boolean;
  onClose: () => void;
  source: MoveSource | null;
  // Open tabs, excluding the source when it is a tab.
  tabs: Tab[];
  // Non-paid checks, excluding the source when it is a check.
  tableChecks: TableCheck[];
  tables: Table[];
  onConfirm: (
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => Promise<void>;
}

export const MoveItemsModal: React.FC<MoveItemsModalProps> = ({
  isOpen, onClose, source, tabs, tableChecks, tables, onConfirm,
}) => {
  const { t } = useTranslation(['pos', 'common']);

  // All hooks before any early return.
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [destination, setDestination] = useState<Destination>(null);
  const [newTabName, setNewTabName] = useState('');

  // Reset selections when the modal opens or the source changes.
  useEffect(() => {
    if (isOpen) {
      setQuantities({});
      setNewTabName('');
      setDestination(null);
    }
  }, [isOpen, source?.id]);

  const totalToMove = useMemo(
    () => Object.values(quantities).reduce((sum, qty) => sum + qty, 0),
    [quantities]
  );

  if (!isOpen || !source) return null;

  const handleQuantityChange = (orderItemId: string, change: number) => {
    const sourceItem = source.items.find(item => item.id === orderItemId);
    if (!sourceItem) return;
    const currentQty = quantities[orderItemId] ?? 0;
    const newQty = currentQty + change;
    if (newQty >= 0 && newQty <= sourceItem.quantity) {
      setQuantities(prev => ({ ...prev, [orderItemId]: newQty }));
    }
  };

  const destinationLabel = (): string | null => {
    if (!destination) return null;
    if (destination.kind === 'tab') {
      return tabs.find(tb => tb.id === destination.id)?.name ?? '';
    }
    if (destination.kind === 'check') {
      const check = tableChecks.find(c => c.id === destination.id);
      if (!check) return '';
      const tableName = tables.find(tb => tb.id === check.tableId)?.name;
      return tableName ? `${tableName} · ${check.name}` : check.name;
    }
    return newTabName.trim() || t('pos:moveModal.newTabShort');
  };

  const disableReason = (): string | null => {
    if (!destination) return t('pos:moveModal.selectDestination');
    if (totalToMove === 0) return t('pos:moveModal.chooseAtLeastOne');
    return null;
  };

  const handleConfirm = async () => {
    if (disableReason()) return;
    // disableReason() already rejects a missing destination; this narrows it for TS
    if (!destination) return;

    const itemsToMove: OrderItem[] = [];
    Object.entries(quantities).forEach(([orderItemId, quantity]) => {
      if (quantity > 0) {
        const sourceItem = source.items.find(item => item.id === orderItemId);
        if (sourceItem) itemsToMove.push({ ...sourceItem, quantity });
      }
    });

    let payload: { kind: 'check' | 'tab'; id?: string | number; newName?: string };
    if (destination.kind === 'new-tab') {
      const typed = newTabName.trim();
      payload = { kind: 'tab', ...(typed ? { newName: typed } : {}) };
    } else {
      payload = { kind: destination.kind, id: destination.id };
    }

    await onConfirm(payload, itemsToMove);
  };

  const getItemDisplayName = (item: OrderItem): string =>
    item.name || t('pos:floorPanel.itemCount', { count: 1 });

  const checkTileLabel = (check: TableCheck): string => {
    const tableName = tables.find(tb => tb.id === check.tableId)?.name;
    const total = check.items.reduce((s, i) => addMoney(s, multiplyMoney(i.price, i.quantity)), 0);
    return [tableName, check.name].filter(Boolean).join(' · ') + ` · €${total.toFixed(0)}`;
  };

  return (
    <div className="fixed inset-0 bg-slate-900 bg-opacity-70 flex items-center justify-center z-50 p-6">
      <div className="bg-slate-800 rounded-lg shadow-xl w-full max-w-md sm:max-w-lg max-h-[90vh] flex flex-col border border-slate-700">
        <div className="p-6 flex-shrink-0">
          <div className="flex justify-between items-center mb-6">
            <div>
              <h2 className="text-2xl font-bold text-amber-500">{t('pos:moveModal.title')}</h2>
              <p className="text-base text-slate-300">
                {t('pos:moveModal.from')}{' '}
                <span className="font-semibold text-white">{source.name}</span>
              </p>
            </div>
            <button
              onClick={onClose}
              className="text-slate-400 hover:text-white text-3xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition"
              aria-label={t('common:buttons.close')}
            >
              &times;
            </button>
          </div>
        </div>

        <div className="p-6 space-y-4 flex-grow overflow-y-auto">
          {/* 1. Item quantity pickers */}
          <div>
            <h3 className="text-lg font-semibold mb-3 text-slate-300">
              {t('pos:moveModal.selectQuantities')}
            </h3>
            <div className="bg-slate-900 rounded-md max-h-72 overflow-y-auto p-3 space-y-3">
              {source.items.length === 0 ? (
                <p className="text-slate-400 text-center p-4">{t('pos:moveModal.noItems')}</p>
              ) : (
                source.items.map(item => (
                  <div key={item.id} className="flex justify-between items-center bg-slate-800 p-3 rounded-md">
                    <div>
                      <span className="font-semibold text-base text-white">{getItemDisplayName(item)}</span>
                      <span className="text-sm text-slate-400 ml-2">
                        {t('pos:moveModal.outOf', { quantity: item.quantity })}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => handleQuantityChange(item.id, -1)}
                        disabled={(quantities[item.id] || 0) === 0}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-600 transition"
                        aria-label={t('pos:moveModal.decrease')}
                      >
                        -
                      </button>
                      <span className="w-8 text-center font-bold text-xl text-white">
                        {quantities[item.id] || 0}
                      </span>
                      <button
                        onClick={() => handleQuantityChange(item.id, 1)}
                        disabled={(quantities[item.id] || 0) >= item.quantity}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-600 transition"
                        aria-label={t('pos:moveModal.increase')}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 2. Destination picker */}
          <div>
            <h3 className="text-lg font-semibold mb-3 text-slate-300">
              {t('pos:moveModal.chooseDestination')}
            </h3>
            {tabs.length === 0 && tableChecks.length === 0 && (
              <p className="text-slate-400 text-sm">{t('pos:moveModal.noDestinations')}</p>
            )}
            {tabs.length > 0 && (
              <>
                <p className="text-xs uppercase tracking-wide text-slate-500 mb-2">{t('pos:moveModal.openTabs')}</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-3">
                  {tabs.map(tab => (
                    <button
                      key={tab.id}
                      onClick={() => setDestination({ kind: 'tab', id: tab.id })}
                      className={`p-3 rounded-md font-semibold text-base truncate transition text-white text-left ${
                        destination?.kind === 'tab' && destination.id === tab.id
                          ? 'bg-amber-500 ring-2 ring-amber-400'
                          : 'bg-slate-700 hover:bg-slate-600'
                      }`}
                    >
                      {tab.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            {tableChecks.length > 0 && (
              <>
                <p className="text-xs uppercase tracking-wide text-slate-500 mb-2">{t('pos:moveModal.tables')}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                  {tableChecks.map(check => (
                    <button
                      key={check.id}
                      onClick={() => setDestination({ kind: 'check', id: check.id })}
                      className={`p-3 rounded-md font-semibold text-sm truncate transition text-white text-left ${
                        destination?.kind === 'check' && destination.id === check.id
                          ? 'bg-amber-500 ring-2 ring-amber-400'
                          : 'bg-slate-700 hover:bg-slate-600'
                      }`}
                    >
                      {checkTileLabel(check)}
                    </button>
                  ))}
                </div>
              </>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <button
                onClick={() => setDestination({ kind: 'new-tab' })}
                className={`p-3 rounded-md font-semibold text-base transition text-white ${
                  destination?.kind === 'new-tab' ? 'bg-amber-500 ring-2 ring-amber-400' : 'bg-slate-700 hover:bg-slate-600'
                }`}
              >
                {t('pos:moveModal.newTab')}
              </button>
            </div>
            {destination?.kind === 'new-tab' && (
              <div className="mt-3">
                <VKeyboardInput
                  k-type="full"
                  type="text"
                  value={newTabName}
                  onChange={(e) => setNewTabName(e.target.value)}
                  placeholder={t('pos:moveModal.newTabNamePlaceholder')}
                  className="w-full p-3 bg-slate-900 border border-slate-700 rounded-md text-white placeholder-slate-400"
                  style={{ color: '#ffffff', backgroundColor: '#0f172a' }}
                  autoFocus
                  onKeyPress={(e: React.KeyboardEvent<HTMLInputElement>) => {
                    if (e.key === 'Enter') void handleConfirm();
                  }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1 p-6 border-t border-slate-700 flex-shrink-0">
          <div className="flex justify-end gap-4 w-full">
            <button
              onClick={onClose}
              className="bg-slate-700 hover:bg-slate-600 text-white font-semibold py-3 px-6 rounded-md text-base transition"
            >
              {t('common:buttons.cancel')}
            </button>
            <button
              onClick={() => void handleConfirm()}
              disabled={disableReason() !== null}
              className="bg-green-500 hover:bg-green-600 text-white font-semibold py-3 px-6 rounded-md disabled:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed text-base transition"
            >
              {t('pos:moveModal.moveCount', { count: totalToMove, name: destinationLabel() ?? '' })}
            </button>
          </div>
          {disableReason() && (
            <p className="text-xs text-slate-400">{disableReason()}</p>
          )}
        </div>
      </div>
    </div>
  );
};
