import React from 'react';
import { useTranslation } from 'react-i18next';
import type { Table, TableCheck, OrderItem } from '@shared/types';
import { addMoney, multiplyMoney } from '../../utils/money';
import { formatCurrency } from '../../utils/formatting';

// TableDetailPanel shows a single table and its ONE open order (one order per
// table, per the split-payment contract). A free table offers one huge primary
// action ("Start order"); an occupied table shows a single order card with
// items, the running total (remaining after any split payments), and the
// actions: Pay, Request bill, Move, Edit items.

interface TableDetailPanelProps {
  table: Table | null;
  checks: TableCheck[];
  activeTableCheck: TableCheck | null;
  currentUserRole: string;
  onCreateCheck: (tableId: string, name?: string) => Promise<void>;
  onEditCheck: (check: TableCheck) => void;
  onSaveCheck: () => Promise<void>;
  onCloseCheck: (checkId: string) => Promise<void>;
  onRequestBill: (checkId: string) => Promise<void>;
  onPayCheck: (checkId: string) => Promise<void>;
  onRequestMove: (check: TableCheck) => void;
  onClose: () => void;
}

const STATUS_BADGE: Record<TableCheck['status'], string> = {
  open: 'bg-green-600 text-white',
  bill_requested: 'bg-yellow-500 text-black',
  paid: 'bg-slate-500 text-white',
};

function orderTotal(items: OrderItem[]): number {
  return items.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0);
}

function paidTotal(check: TableCheck): number {
  return (check.payments ?? []).reduce((sum, p) => addMoney(sum, p.amount), 0);
}

function seatedMinutes(check: TableCheck): number {
  return Math.max(0, Math.floor((Date.now() - new Date(check.createdAt).getTime()) / 60000));
}

export const TableDetailPanel: React.FC<TableDetailPanelProps> = ({
  table, checks, activeTableCheck, currentUserRole,
  onCreateCheck, onEditCheck, onSaveCheck, onCloseCheck, onRequestBill,
  onPayCheck, onRequestMove,
  onClose,
}) => {
  const { t } = useTranslation(['pos', 'common']);

  const isAdmin = currentUserRole === 'Admin' || currentUserRole === 'ADMIN';

  if (!table) {
    return (
      <div className="h-full bg-slate-900 rounded-lg border border-slate-700 flex items-center justify-center p-6">
        <p className="text-slate-400 text-center">{t('pos:floorPanel.selectTableHint')}</p>
      </div>
    );
  }

  // One open order per table (contract): anything beyond the first is a stale
  // server state — surface only the newest so the UI can't offer two pay paths.
  const openChecks = checks.filter(c => c.status !== 'paid');
  const order = openChecks.length > 0
    ? openChecks.reduce((a, b) => (new Date(a.createdAt) >= new Date(b.createdAt) ? a : b))
    : null;

  return (
    <div className="h-full bg-slate-900 rounded-lg border border-slate-700 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-slate-700 flex-shrink-0">
        <div>
          <h3 className="text-lg font-bold text-white">{table.name}</h3>
          <p className="text-xs text-slate-400">
            {t('pos:floorPanel.statusLabel')}: {t(`pos:table.status.${table.status}`)}
          </p>
        </div>
        <button
          onClick={onClose}
          className="text-slate-400 hover:text-white text-2xl leading-none px-2 min-h-11 min-w-11"
          aria-label={t('common:buttons.close')}
        >
          ×
        </button>
      </div>

      {/* Primary action area */}
      <div className="p-4 border-b border-slate-700 flex-shrink-0">
        {!order && table.status !== 'unavailable' && (
          <button
            onClick={() => onCreateCheck(table.id)}
            className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold
                       text-lg py-5 rounded-xl transition min-h-14"
          >
            {t('pos:floorPanel.startOrder')}
          </button>
        )}
        {!order && table.status === 'unavailable' && (
          <p className="text-slate-400 text-sm py-4 text-center">
            {t('pos:floorPanel.outOfServiceHint')}
          </p>
        )}
        {activeTableCheck && activeTableCheck.tableId === table.id && (
          <button
            onClick={onSaveCheck}
            className="w-full mt-2 bg-sky-600 hover:bg-sky-500 text-white font-semibold py-2 rounded-md transition min-h-11"
          >
            {t('pos:floorPanel.saveActiveCheck', { name: activeTableCheck.name })}
          </button>
        )}
      </div>

      {/* Single order card */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {!order && table.status !== 'unavailable' && (
          <p className="text-slate-500 text-sm text-center py-8">{t('pos:floorPanel.noChecks')}</p>
        )}
        {order && (() => {
          const isActive = activeTableCheck?.id === order.id;
          const total = orderTotal(order.items);
          const paid = paidTotal(order);
          const remaining = addMoney(total, -paid) > 0 ? addMoney(total, -paid) : 0;
          return (
            <div
              className={`rounded-lg border p-3 ${
                isActive ? 'border-sky-500 bg-sky-950/40' : 'border-slate-700 bg-slate-800'
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-white truncate">{order.name}</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold flex-shrink-0 ${STATUS_BADGE[order.status]}`}>
                    {t(`pos:floorPanel.checkStatus.${order.status}`)}
                  </span>
                </div>
                <span className="text-sm font-semibold text-amber-400 ml-2">
                  {formatCurrency(remaining)}
                </span>
              </div>

              <div className="text-xs text-slate-400 mb-2">
                {order.items.length === 0
                  ? t('pos:floorPanel.emptyCheck')
                  : t('pos:floorPanel.itemCount', { count: order.items.length })}
                {' · '}
                {t('pos:floorPanel.seatedFor', { count: seatedMinutes(order) })}
                {paid > 0 && (
                  <> · {t('pos:floorPanel.paidSoFar', { paid: formatCurrency(paid) })}</>
                )}
              </div>

              {/* Items */}
              {order.items.length > 0 && (
                <div className="mb-3 space-y-1">
                  {order.items.map(item => (
                    <div key={item.id} className="flex justify-between text-sm text-slate-300">
                      <span className="truncate">{item.name} × {item.quantity}</span>
                      <span className="ml-2 flex-shrink-0">
                        {formatCurrency(multiplyMoney(item.price, item.quantity))}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Pay / Request bill / Move / Edit items */}
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => onPayCheck(order.id)}
                  className="bg-amber-500 hover:bg-amber-400 text-slate-900 font-bold px-4 py-2 rounded-lg text-sm min-h-11"
                >
                  {t('pos:floorPanel.pay')} {formatCurrency(remaining)}
                </button>
                {order.status === 'open' && (
                  <button
                    onClick={() => onRequestBill(order.id)}
                    className="bg-yellow-600 hover:bg-yellow-500 text-black px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.requestBill')}
                  </button>
                )}
                {order.items.length > 0 && (
                  <button
                    onClick={() => onRequestMove(order)}
                    className="bg-purple-700 hover:bg-purple-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.move')}
                  </button>
                )}
                <button
                  onClick={() => onEditCheck(order)}
                  className="bg-sky-700 hover:bg-sky-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                >
                  {t('pos:floorPanel.editItems')}
                </button>
                {order.items.length === 0 && isAdmin && (
                  <button
                    onClick={() => onCloseCheck(order.id)}
                    className="bg-red-700 hover:bg-red-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.closeCheck')}
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
};
