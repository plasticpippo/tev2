import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, Table, TableCheck } from '../../shared/types';
import { addMoney, multiplyMoney } from '../utils/money';
import { useToast } from '../contexts/ToastContext';
import * as api from '../services/apiService';

// SendToTableModal: send the standing cart to a table as (or onto) its single
// open order. One tap per table = get-or-create the table's order
// (POST /api/table-checks {tableId} — the backend returns the existing open
// order when one exists) + server-side append of the cart items.
// One order per table, so the grid is the whole picker — no check list.

interface SendToTableModalProps {
  isOpen: boolean;
  onClose: () => void;
  tables: Table[];
  tableChecks: TableCheck[];
  orderItems: OrderItem[];
  onSent?: (table: Table) => void;
}

function orderTotal(items: OrderItem[]): number {
  return items.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0);
}

export const SendToTableModal: React.FC<SendToTableModalProps> = ({
  isOpen, onClose, tables, tableChecks, orderItems, onSent,
}) => {
  const { t } = useTranslation(['pos', 'common']);
  const { addToast } = useToast();
  const [sendingTableId, setSendingTableId] = useState<string | null>(null);

  const cartTotal = useMemo(() => orderTotal(orderItems), [orderItems]);

  // One row per table: open-order total (€0 for free tables), seated minutes,
  // occupied tables first, then by name.
  const rows = useMemo(() => {
    const byTable = new Map<string, TableCheck>();
    tableChecks.forEach(c => {
      if (c.status === 'paid') return;
      if (!byTable.has(c.tableId)) byTable.set(c.tableId, c);
    });
    const seatedMinutes = (c?: TableCheck) =>
      c ? Math.max(0, Math.floor((Date.now() - new Date(c.createdAt).getTime()) / 60000)) : 0;
    return tables
      .map(table => {
        const check = byTable.get(table.id);
        return {
          table,
          check,
          total: check ? orderTotal(check.items) : 0,
          minutes: seatedMinutes(check),
          occupied: table.status === 'occupied' || table.status === 'bill_requested' || !!check,
        };
      })
      .sort((a, b) =>
        (b.occupied ? 1 : 0) - (a.occupied ? 1 : 0) ||
        a.table.name.localeCompare(b.table.name)
      );
  }, [tables, tableChecks]);

  if (!isOpen) return null;

  const handleSend = async (table: Table, check?: TableCheck) => {
    if (sendingTableId || orderItems.length === 0) return;
    setSendingTableId(table.id);
    try {
      // Get-or-create: the backend now returns the table's existing open order
      // (200) instead of creating a second one (201).
      const order = await api.saveTableCheck({
        tableId: table.id,
        items: [],
        status: 'open',
        ...(check ? { id: check.id, version: check.version, name: check.name } : {}),
      });
      const saved = await api.appendTableCheckItems(order.id, orderItems);
      addToast(
        t('pos:sendToTable.sent', { table: table.name, total: orderTotal(saved.items).toFixed(2) }),
        'success',
        4000
      );
      onSent?.(table);
      onClose();
    } catch (error) {
      const message = error instanceof Error ? error.message : t('pos:sendToTable.sendFailed');
      addToast(message, 'error', 5000);
    } finally {
      setSendingTableId(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('pos:sendToTable.title')}
        className="bg-slate-800 rounded-lg shadow-xl w-full max-w-md p-4 border border-slate-700 max-h-[85vh] flex flex-col"
      >
        <div className="flex justify-between items-center mb-3 flex-shrink-0">
          <h2 className="text-xl font-bold text-amber-400">{t('pos:sendToTable.title')}</h2>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white text-3xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition"
            aria-label={t('common:buttons.close')}
          >
            &times;
          </button>
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-2 gap-2">
          {rows.map(({ table, check, total, minutes, occupied }) => (
            <button
              key={table.id}
              onClick={() => handleSend(table, check)}
              disabled={sendingTableId !== null || table.status === 'unavailable'}
              className={`text-left p-3 rounded-lg border transition min-h-16 flex flex-col justify-between ${
                sendingTableId === table.id
                  ? 'bg-amber-700 border-amber-500'
                  : occupied
                    ? 'bg-slate-900 border-slate-600 hover:border-amber-500'
                    : 'bg-slate-900 border-slate-700 hover:border-emerald-500'
              } disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="font-semibold text-white truncate">{table.name}</span>
                {occupied && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-slate-700 text-slate-200 flex-shrink-0">
                    {t('pos:floorPanel.seatedFor', { count: minutes })}
                  </span>
                )}
              </div>
              <span className={`text-sm font-bold ${occupied ? 'text-amber-400' : 'text-slate-500'}`}>
                €{total.toFixed(2)}
              </span>
            </button>
          ))}
        </div>

        <div className="pt-3 mt-2 border-t border-slate-700 flex justify-between items-center flex-shrink-0">
          <span className="text-slate-300 text-sm">{t('pos:sendToTable.cartTotal')}</span>
          <span className="text-lg font-bold text-green-400">€{cartTotal.toFixed(2)}</span>
        </div>
      </div>
    </div>
  );
};
