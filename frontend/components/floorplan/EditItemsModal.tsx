import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem } from '@shared/types';
import { addMoney, multiplyMoney } from '../../utils/money';
import { formatCurrency } from '../../utils/formatting';
import { VKeyboardInput } from '../VKeyboardInput';

// EditItemsModal is the at-a-glance editor for any open order (bar tab or
// table check): rename it and adjust its item quantities with large touch
// targets, committing everything in one version-guarded PUT. Editing is
// draft-local — Cancel discards, nothing is written until Save.

export interface EditOrderSource {
  kind: 'check' | 'tab';
  id: string | number;
  name: string;
  items: OrderItem[];
}

export interface EditOrderChanges {
  name: string;
  items: OrderItem[];
}

interface EditItemsModalProps {
  isOpen: boolean;
  onClose: () => void;
  source: EditOrderSource | null;
  onSave: (changes: EditOrderChanges) => Promise<void>;
}

export const EditItemsModal: React.FC<EditItemsModalProps> = ({
  isOpen, onClose, source, onSave,
}) => {
  const { t } = useTranslation(['pos', 'common']);

  // All hooks before any early return.
  const [name, setName] = useState('');
  const [items, setItems] = useState<OrderItem[]>([]);
  const [saving, setSaving] = useState(false);

  // Reset the draft when the modal opens or the source changes.
  useEffect(() => {
    if (isOpen && source) {
      setName(source.name);
      setItems(source.items.map(i => ({ ...i }))); // draft copy — never mutate cached appData
    }
  }, [isOpen, source?.id]);

  const total = useMemo(
    () => items.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0),
    [items]
  );

  if (!isOpen || !source) return null;

  const changeQty = (itemId: string, delta: number) => {
    setItems(prev =>
      prev.map(i => (i.id === itemId ? { ...i, quantity: Math.max(1, i.quantity + delta) } : i))
    );
  };

  const removeItem = (itemId: string) => {
    setItems(prev => prev.filter(i => i.id !== itemId));
  };

  const trimmedName = name.trim();
  const nameError = trimmedName.length === 0 ? t('pos:editModal.nameRequired') : null;
  const canSave = nameError === null && !saving;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave({ name: trimmedName, items });
      onClose();
    } catch {
      // The failure has already been surfaced (context toast); keep the modal
      // open so the user's edits are not lost
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900 bg-opacity-70 flex items-center justify-center z-50 p-6">
      <div className="bg-slate-800 rounded-lg shadow-xl w-full max-w-md sm:max-w-lg max-h-[90vh] flex flex-col border border-slate-700">
        <div className="p-6 flex-shrink-0">
          <div className="flex justify-between items-center mb-6">
            <div>
              <h2 className="text-2xl font-bold text-amber-500">{t('pos:editModal.title')}</h2>
              <p className="text-base text-slate-300">
                {t('pos:editModal.editing')}{' '}
                <span className="font-semibold text-white">{source.name}</span>
              </p>
            </div>
            <button
              onClick={onClose}
              disabled={saving}
              className="text-slate-400 hover:text-white text-3xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition disabled:opacity-50"
              aria-label={t('common:buttons.close')}
            >
              &times;
            </button>
          </div>
        </div>

        <div className="px-6 space-y-4 flex-grow overflow-y-auto pb-6">
          {/* 1. Name */}
          <div>
            <label className="block text-lg font-semibold mb-2 text-slate-300" htmlFor="edit-order-name">
              {t('pos:editModal.nameLabel')}
            </label>
            <VKeyboardInput
              id="edit-order-name"
              k-type="full"
              type="text"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('pos:editModal.namePlaceholder')}
              className="w-full p-3 bg-slate-900 border border-slate-700 rounded-md text-white placeholder-slate-400"
              style={{ color: '#ffffff', backgroundColor: '#0f172a' }}
            />
          </div>

          {/* 2. Item quantity editors */}
          <div>
            <h3 className="text-lg font-semibold mb-3 text-slate-300">
              {t('pos:editModal.itemsTitle')}
            </h3>
            <div className="bg-slate-900 rounded-md p-3 space-y-3">
              {items.length === 0 ? (
                <p className="text-slate-400 text-center p-4">{t('pos:editModal.noItems')}</p>
              ) : (
                items.map(item => (
                  <div
                    key={item.id}
                    className="flex justify-between items-center bg-slate-800 p-3 rounded-md gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-base text-white truncate">{item.name}</p>
                      <p className="text-sm text-slate-400">{formatCurrency(item.price)}</p>
                    </div>
                    <div className="flex items-center gap-3 flex-shrink-0">
                      <button
                        onClick={() => changeQty(item.id, -1)}
                        disabled={item.quantity <= 1}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-600 transition"
                        aria-label={t('pos:editModal.decrease')}
                      >
                        −
                      </button>
                      <span className="w-8 text-center font-bold text-xl text-white">
                        {item.quantity}
                      </span>
                      <button
                        onClick={() => changeQty(item.id, 1)}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center hover:bg-slate-600 transition"
                        aria-label={t('pos:editModal.increase')}
                      >
                        +
                      </button>
                      <button
                        onClick={() => removeItem(item.id)}
                        className="w-11 h-11 min-h-11 min-w-11 bg-red-700 hover:bg-red-600 rounded-full text-lg font-bold flex items-center justify-center transition"
                        aria-label={t('pos:editModal.remove')}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-col items-end gap-1 p-6 border-t border-slate-700 flex-shrink-0">
          <div className="flex justify-end gap-4 w-full">
            <button
              onClick={onClose}
              disabled={saving}
              className="bg-slate-700 hover:bg-slate-600 text-white font-semibold py-3 px-6 rounded-md text-base transition disabled:opacity-50"
            >
              {t('common:buttons.cancel')}
            </button>
            <button
              onClick={() => void handleSave()}
              disabled={!canSave}
              className="bg-green-500 hover:bg-green-600 text-white font-semibold py-3 px-6 rounded-md disabled:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed text-base transition"
            >
              {t('pos:editModal.saveTotal', { total: formatCurrency(total) })}
            </button>
          </div>
          {nameError && <p className="text-xs text-red-400">{nameError}</p>}
        </div>
      </div>
    </div>
  );
};
