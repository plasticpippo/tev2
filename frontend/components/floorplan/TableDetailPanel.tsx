import React from 'react';
import { useTranslation } from 'react-i18next';
import type { Table, TableCheck, OrderItem } from '@shared/types';
import { addMoney, multiplyMoney } from '../../utils/money';

// TableDetailPanel shows a single table's checks and the actions on them.
// A free table offers one huge primary action ("Start order"); each open check
// exposes Pay directly (load into cart + open the payment modal), the
// secondary actions add-cart / request-bill / move, and "Edit items" which
// opens the shared EditItemsModal (rename + touch-friendly item editing)
// instead of round-tripping through the cart.

interface TableDetailPanelProps {
  table: Table | null;
  checks: TableCheck[];
  activeTableCheck: TableCheck | null;
  currentUserRole: string;
  onCreateCheck: (tableId: string, name?: string) => Promise<void>;
  onEditCheck: (check: TableCheck) => void;
  onSaveCheck: () => Promise<void>;
  onAddToCheck: (checkId: string) => Promise<void>;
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

function checkTotal(items: OrderItem[]): number {
  return items.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0);
}

function seatedMinutes(check: TableCheck): number {
  return Math.max(0, Math.floor((Date.now() - new Date(check.createdAt).getTime()) / 60000));
}

export const TableDetailPanel: React.FC<TableDetailPanelProps> = ({
  table, checks, activeTableCheck, currentUserRole,
  onCreateCheck, onEditCheck, onSaveCheck, onAddToCheck, onCloseCheck, onRequestBill,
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

  const openChecks = checks.filter(c => c.status !== 'paid');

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
        {openChecks.length === 0 && table.status !== 'unavailable' ? (
          <button
            onClick={() => onCreateCheck(table.id)}
            className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold
                       text-lg py-5 rounded-xl transition min-h-14"
          >
            {t('pos:floorPanel.startOrder')}
          </button>
        ) : openChecks.length === 0 ? (
          <p className="text-slate-400 text-sm py-4 text-center">
            {t('pos:floorPanel.outOfServiceHint')}
          </p>
        ) : (
          <button
            onClick={() => onCreateCheck(table.id)}
            className="w-full bg-slate-700 hover:bg-slate-600 text-white font-semibold
                       text-sm py-2.5 rounded-lg transition min-h-11"
          >
            + {t('pos:floorPanel.openAnotherCheck')}
          </button>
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

      {/* Checks list */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {openChecks.length === 0 && table.status !== 'unavailable' && (
          <p className="text-slate-500 text-sm text-center py-8">{t('pos:floorPanel.noChecks')}</p>
        )}
        {openChecks.map(check => {
          const isActive = activeTableCheck?.id === check.id;
          const total = checkTotal(check.items);
          return (
            <div
              key={check.id}
              className={`rounded-lg border p-3 ${
                isActive ? 'border-sky-500 bg-sky-950/40' : 'border-slate-700 bg-slate-800'
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-white truncate">{check.name}</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold flex-shrink-0 ${STATUS_BADGE[check.status]}`}>
                    {t(`pos:floorPanel.checkStatus.${check.status}`)}
                  </span>
                </div>
                <span className="text-sm font-semibold text-amber-400 ml-2">
                  €{total.toFixed(2)}
                </span>
              </div>

              <div className="text-xs text-slate-400 mb-2">
                {check.items.length === 0
                  ? t('pos:floorPanel.emptyCheck')
                  : t('pos:floorPanel.itemCount', { count: check.items.length })}
                {' · '}
                {t('pos:floorPanel.seatedFor', { count: seatedMinutes(check) })}
              </div>

              {/* One primary + three secondary actions, always the same shape */}
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => onPayCheck(check.id)}
                  className="bg-amber-500 hover:bg-amber-400 text-slate-900 font-bold px-4 py-2 rounded-lg text-sm min-h-11"
                >
                  {t('pos:floorPanel.pay')} €{total.toFixed(2)}
                </button>
                <button
                  onClick={() => onAddToCheck(check.id)}
                  className="bg-emerald-700 hover:bg-emerald-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                >
                  {t('pos:floorPanel.addCart')}
                </button>
                {check.status === 'open' && (
                  <button
                    onClick={() => onRequestBill(check.id)}
                    className="bg-yellow-600 hover:bg-yellow-500 text-black px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.requestBill')}
                  </button>
                )}
                {check.items.length > 0 && (
                  <button
                    onClick={() => onRequestMove(check)}
                    className="bg-purple-700 hover:bg-purple-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.move')}
                  </button>
                )}
                <button
                  onClick={() => onEditCheck(check)}
                  className="bg-sky-700 hover:bg-sky-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                >
                  {t('pos:floorPanel.editItems')}
                </button>
                {check.items.length === 0 && isAdmin && (
                  <button
                    onClick={() => onCloseCheck(check.id)}
                    className="bg-red-700 hover:bg-red-600 text-white px-3 py-2 rounded-lg text-sm min-h-11"
                  >
                    {t('pos:floorPanel.closeCheck')}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
