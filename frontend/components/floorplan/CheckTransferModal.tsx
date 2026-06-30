import React, { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { Tab, TableCheck, OrderItem } from '../../shared/types';
import { VKeyboardInput } from '../VKeyboardInput';

// CheckTransferModal moves items FROM a table check TO a tab (existing or new).
// It is the floor-plan counterpart to TransferItemsModal (which moves items
// between tabs). It uses the atomic PUT /api/table-checks/transfer endpoint via
// TableCheckContext.handleTransfer.

type Destination =
  | { kind: 'tab'; mode: 'existing'; id: number }
  | { kind: 'tab'; mode: 'new' }
  | null;

interface CheckTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  sourceCheck: TableCheck | null;
  allTabs: Tab[];
  onConfirm: (
    source: { kind: 'check'; id: string },
    destination: { kind: 'tab'; id?: number; newName?: string },
    itemsToMove: OrderItem[]
  ) => void;
}

export const CheckTransferModal: React.FC<CheckTransferModalProps> = ({
  isOpen, onClose, sourceCheck, allTabs, onConfirm,
}) => {
  const { t } = useTranslation(['pos', 'common']);

  // All hooks before any early return.
  const [transferQuantities, setTransferQuantities] = useState<Record<string, number>>({});
  const [destination, setDestination] = useState<Destination>(null);
  const [newTabName, setNewTabName] = useState('');

  // Reset selections when the modal opens or the source check changes.
  // Depends on the id (not the object ref, which changes every render).
  useEffect(() => {
    if (isOpen) {
      setTransferQuantities({});
      setNewTabName('');
      setDestination(null);
    }
  }, [isOpen, sourceCheck?.id]);

  const totalItemsToMove = useMemo(
    () => Object.values(transferQuantities).reduce((sum, qty) => sum + qty, 0),
    [transferQuantities]
  );

  if (!isOpen || !sourceCheck) return null;

  const handleQuantityChange = (orderItemId: string, change: number) => {
    const sourceItem = sourceCheck.items.find(item => item.id === orderItemId);
    if (!sourceItem) return;
    const currentQty = transferQuantities[orderItemId] ?? 0;
    const newQty = currentQty + change;
    if (newQty >= 0 && newQty <= sourceItem.quantity) {
      setTransferQuantities(prev => ({ ...prev, [orderItemId]: newQty }));
    }
  };

  const handleConfirm = () => {
    const itemsToMove: OrderItem[] = [];
    Object.entries(transferQuantities).forEach(([orderItemId, quantity]) => {
      if (quantity > 0) {
        const sourceItem = sourceCheck.items.find(item => item.id === orderItemId);
        if (sourceItem) {
          itemsToMove.push({ ...sourceItem, quantity });
        }
      }
    });

    if (!destination || itemsToMove.length === 0) return;

    if (destination.mode === 'new') {
      if (!newTabName.trim()) return;
      onConfirm(
        { kind: 'check', id: sourceCheck.id },
        { kind: 'tab', newName: newTabName.trim() },
        itemsToMove
      );
    } else {
      onConfirm(
        { kind: 'check', id: sourceCheck.id },
        { kind: 'tab', id: destination.id },
        itemsToMove
      );
    }
  };

  const isMoveDisabled =
    !destination ||
    totalItemsToMove === 0 ||
    (destination.mode === 'new' && !newTabName.trim());

  const getItemDisplayName = (item: OrderItem): string =>
    item.name || `${t('pos:floorPanel.itemCount', { count: 1 })}`;

  return (
    <div className="fixed inset-0 bg-slate-900 bg-opacity-70 flex items-center justify-center z-50 p-6">
      <div className="bg-slate-800 rounded-lg shadow-xl w-full max-w-md sm:max-w-lg max-h-[90vh] flex flex-col border border-slate-700">
        <div className="p-6 flex-shrink-0">
          <div className="flex justify-between items-center mb-6">
            <div>
              <h2 className="text-2xl font-bold text-amber-500">{t('pos:checkTransfer.title')}</h2>
              <p className="text-base text-slate-300">
                {t('pos:checkTransfer.fromCheck')}{' '}
                <span className="font-semibold text-white">{sourceCheck.name}</span>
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
          {/* Item quantity pickers */}
          <div>
            <h3 className="text-lg font-semibold mb-3 text-slate-300">
              {t('pos:checkTransfer.selectQuantities')}
            </h3>
            <div className="bg-slate-900 rounded-md max-h-72 overflow-y-auto p-3 space-y-3">
              {sourceCheck.items.length === 0 ? (
                <p className="text-slate-400 text-center p-4">{t('pos:floorPanel.emptyCheck')}</p>
              ) : (
                sourceCheck.items.map(item => (
                  <div key={item.id} className="flex justify-between items-center bg-slate-800 p-3 rounded-md">
                    <div>
                      <span className="font-semibold text-base text-white">{getItemDisplayName(item)}</span>
                      <span className="text-sm text-slate-400 ml-2">
                        {t('pos:checkTransfer.outOf', { quantity: item.quantity })}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => handleQuantityChange(item.id, -1)}
                        disabled={(transferQuantities[item.id] || 0) === 0}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-600 transition"
                        aria-label={t('pos:checkTransfer.decrease')}
                      >
                        -
                      </button>
                      <span className="w-8 text-center font-bold text-xl text-white">
                        {transferQuantities[item.id] || 0}
                      </span>
                      <button
                        onClick={() => handleQuantityChange(item.id, 1)}
                        disabled={(transferQuantities[item.id] || 0) >= item.quantity}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-600 transition"
                        aria-label={t('pos:checkTransfer.increase')}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Destination picker */}
          <div>
            <h3 className="text-lg font-semibold mb-3 text-slate-300">
              {t('pos:checkTransfer.chooseDestination')}
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {allTabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setDestination({ kind: 'tab', mode: 'existing', id: tab.id })}
                  className={`p-3 rounded-md font-semibold text-base truncate transition text-white ${
                    destination?.mode === 'existing' && destination.id === tab.id
                      ? 'bg-amber-500 ring-2 ring-amber-400'
                      : 'bg-slate-700 hover:bg-slate-600'
                  }`}
                >
                  {tab.name}
                </button>
              ))}
              <button
                onClick={() => setDestination({ kind: 'tab', mode: 'new' })}
                className={`p-3 rounded-md font-semibold text-base transition text-white ${
                  destination?.mode === 'new' ? 'bg-amber-500 ring-2 ring-amber-400' : 'bg-slate-700 hover:bg-slate-600'
                }`}
              >
                {t('pos:checkTransfer.newTab')}
              </button>
            </div>
            {destination?.mode === 'new' && (
              <div className="mt-4">
                <VKeyboardInput
                  k-type="full"
                  type="text"
                  value={newTabName}
                  onChange={(e) => setNewTabName(e.target.value)}
                  placeholder={t('pos:checkTransfer.enterTabName')}
                  className="w-full p-3 bg-slate-900 border border-slate-700 rounded-md text-white placeholder-slate-400"
                  style={{ color: '#ffffff', backgroundColor: '#0f172a' }}
                  autoFocus
                  onKeyPress={(e: React.KeyboardEvent<HTMLInputElement>) => {
                    if (e.key === 'Enter') handleConfirm();
                  }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-4 p-6 border-t border-slate-700 flex-shrink-0">
          <button
            onClick={onClose}
            className="bg-slate-700 hover:bg-slate-600 text-white font-semibold py-3 px-6 rounded-md text-base transition"
          >
            {t('common:buttons.cancel')}
          </button>
          <button
            onClick={handleConfirm}
            disabled={isMoveDisabled}
            className="bg-green-500 hover:bg-green-600 text-white font-semibold py-3 px-6 rounded-md disabled:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed text-base transition"
          >
            {t('pos:checkTransfer.moveItems', { count: totalItemsToMove })}
          </button>
        </div>
      </div>
    </div>
  );
};
