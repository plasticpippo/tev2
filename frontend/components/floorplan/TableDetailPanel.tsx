import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Table, TableCheck, OrderItem, Tab } from '../../shared/types';
import { CheckTransferModal } from './CheckTransferModal';

// TableDetailPanel shows a single table's checks and the actions on them.
// This is the table-service equivalent of the TabManager modal: open a check,
// load it into the cart, add the cart to it, request the bill, close it, or
// move items to a tab.

interface TableDetailPanelProps {
  table: Table | null;
  checks: TableCheck[];
  activeTableCheck: TableCheck | null;
  tabs: Tab[];
  currentUserRole: string;
  onCreateCheck: (tableId: string, name?: string) => Promise<void>;
  onLoadCheck: (checkId: string) => Promise<void>;
  onSaveCheck: () => Promise<void>;
  onAddToCheck: (checkId: string) => Promise<void>;
  onCloseCheck: (checkId: string) => Promise<void>;
  onRequestBill: (checkId: string) => Promise<void>;
  onTransfer: (
    source: { kind: 'check' | 'tab'; id: string | number },
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => Promise<void>;
  onClose: () => void;
}

const STATUS_BADGE: Record<TableCheck['status'], string> = {
  open: 'bg-green-600 text-white',
  bill_requested: 'bg-yellow-500 text-black',
  paid: 'bg-slate-500 text-white',
};

function checkTotal(items: OrderItem[]): number {
  return items.reduce((sum, i) => sum + i.price * i.quantity, 0);
}

export const TableDetailPanel: React.FC<TableDetailPanelProps> = ({
  table, checks, activeTableCheck, tabs, currentUserRole,
  onCreateCheck, onLoadCheck, onSaveCheck, onAddToCheck, onCloseCheck, onRequestBill, onTransfer,
  onClose,
}) => {
  const { t } = useTranslation(['pos', 'common']);
  const [transferSourceCheck, setTransferSourceCheck] = useState<TableCheck | null>(null);

  const isAdmin = currentUserRole === 'Admin' || currentUserRole === 'ADMIN';

  const handleConfirmTransfer = (
    source: { kind: 'check'; id: string },
    destination: { kind: 'tab'; id?: number; newName?: string },
    itemsToMove: OrderItem[]
  ) => {
    onTransfer(source, destination, itemsToMove);
    setTransferSourceCheck(null);
  };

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
      <div className="flex items-center justify-between p-4 border-b border-slate-700">
        <div>
          <h3 className="text-lg font-bold text-white">{table.name}</h3>
          <p className="text-xs text-slate-400">
            {t('pos:floorPanel.statusLabel')}: {t(`pos:table.status.${table.status}`)}
          </p>
        </div>
        <button
          onClick={onClose}
          className="text-slate-400 hover:text-white text-2xl leading-none px-2"
          aria-label={t('common:buttons.close')}
        >
          ×
        </button>
      </div>

      {/* Open check button */}
      <div className="p-4 border-b border-slate-700">
        <button
          onClick={() => onCreateCheck(table.id)}
          className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-2 rounded-md transition"
        >
          {t('pos:floorPanel.openNewCheck')}
        </button>
        {activeTableCheck && activeTableCheck.tableId === table.id && (
          <button
            onClick={onSaveCheck}
            className="w-full mt-2 bg-sky-600 hover:bg-sky-500 text-white font-semibold py-2 rounded-md transition"
          >
            {t('pos:floorPanel.saveActiveCheck', { name: activeTableCheck.name })}
          </button>
        )}
      </div>

      {/* Checks list */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {openChecks.length === 0 && (
          <p className="text-slate-500 text-sm text-center py-8">{t('pos:floorPanel.noChecks')}</p>
        )}
        {openChecks.map(check => {
          const isActive = activeTableCheck?.id === check.id;
          return (
            <div
              key={check.id}
              className={`rounded-lg border p-3 ${
                isActive ? 'border-sky-500 bg-sky-950/40' : 'border-slate-700 bg-slate-800'
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-white">{check.name}</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${STATUS_BADGE[check.status]}`}>
                    {t(`pos:floorPanel.checkStatus.${check.status}`)}
                  </span>
                </div>
                <span className="text-sm font-semibold text-amber-400">
                  €{checkTotal(check.items).toFixed(2)}
                </span>
              </div>

              <div className="text-xs text-slate-400 mb-2">
                {check.items.length === 0
                  ? t('pos:floorPanel.emptyCheck')
                  : t('pos:floorPanel.itemCount', { count: check.items.length })}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => onLoadCheck(check.id)}
                  className="bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition"
                >
                  {t('pos:floorPanel.load')}
                </button>
                <button
                  onClick={() => onAddToCheck(check.id)}
                  className="bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition"
                >
                  {t('pos:floorPanel.addCart')}
                </button>
                {check.status === 'open' && (
                  <button
                    onClick={() => onRequestBill(check.id)}
                    className="bg-yellow-600 hover:bg-yellow-500 text-black text-xs font-semibold px-3 py-1.5 rounded-md transition"
                  >
                    {t('pos:floorPanel.requestBill')}
                  </button>
                )}
                {check.items.length > 0 && (
                  <button
                    onClick={() => setTransferSourceCheck(check)}
                    className="bg-purple-700 hover:bg-purple-600 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition"
                  >
                    {t('pos:floorPanel.transfer')}
                  </button>
                )}
                {check.items.length === 0 && isAdmin && (
                  <button
                    onClick={() => onCloseCheck(check.id)}
                    className="bg-red-700 hover:bg-red-600 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition"
                  >
                    {t('pos:floorPanel.closeCheck')}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Transfer-to-tab modal (the check↔tab bridge) */}
      <CheckTransferModal
        isOpen={transferSourceCheck !== null}
        onClose={() => setTransferSourceCheck(null)}
        sourceCheck={transferSourceCheck}
        allTabs={tabs}
        onConfirm={handleConfirmTransfer}
      />
    </div>
  );
};
