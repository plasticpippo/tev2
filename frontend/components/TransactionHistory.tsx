import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { Transaction, User, Till, Settings, Receipt, TransactionConsumption } from '../../shared/types';
import { formatCurrency, formatDate, formatDateOnly, normalizePaymentMethod } from '../utils/formatting';
import { addMoney, multiplyMoney } from '../utils/money';
import { getBusinessDayStart, getBusinessDayRangeForDate, getCurrentBusinessDayLabel } from '../utils/time';
import { ReceiptGenerationModal } from './ReceiptGenerationModal';
import { InvoiceGenerationModal } from './InvoiceGenerationModal';
import { getAuthHeaders } from '../services/apiBase';
import { voidTransaction, getTransactionConsumption } from '../services/transactionService';
import { FilterBar, FilterBarSelect, FilterBarPopover } from './ui/FilterBar';
import { DateRangePresetTabs } from './ui/DateRangePresetTabs';

const API_BASE = import.meta.env.VITE_API_BASE || '';

interface TransactionHistoryProps {
    transactions: Transaction[];
    users: User[];
    tills: Till[];
    settings: Settings;
    onDataUpdate?: () => void;
}

type DateRangePreset = 'today' | 'yesterday' | '7days' | '30days' | 'custom';

export const TransactionHistory: React.FC<TransactionHistoryProps> = ({ transactions, users, tills, settings, onDataUpdate }) => {
  const { t } = useTranslation('admin');
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null);
  const [dateRange, setDateRange] = useState<DateRangePreset>('30days');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [customStartTime, setCustomStartTime] = useState('00:00');
  const [customEndTime, setCustomEndTime] = useState('23:59');
  const [selectedTillId, setSelectedTillId] = useState<'all' | number>('all');
  const [selectedUserId, setSelectedUserId] = useState<'all' | string>('all');
  
  // Receipt generation state
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [transactionForReceipt, setTransactionForReceipt] = useState<Transaction | null>(null);

  // Invoice generation state
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [transactionForInvoice, setTransactionForInvoice] = useState<Transaction | null>(null);

  // Void transaction state
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);

  // Consumption data state
  const [consumptionData, setConsumptionData] = useState<TransactionConsumption | null>(null);
  const [consumptionLoading, setConsumptionLoading] = useState(false);
  const [consumptionError, setConsumptionError] = useState<string | null>(null);

  const filteredTransactions = useMemo(() => {
    const now = new Date();
    let startDate: Date | null = null;
    let endDate: Date | null = null;

    switch (dateRange) {
      case 'today':
        startDate = getBusinessDayStart(settings);
        break;
      case 'yesterday': {
        // Previous business day, same window semantics as the Dashboard ticker
        const label = getCurrentBusinessDayLabel(settings);
        label.setDate(label.getDate() - 1);
        const range = getBusinessDayRangeForDate(label, settings);
        startDate = range.start;
        // range.end is exclusive; the filter compares <= so step back 1ms
        endDate = new Date(range.end.getTime() - 1);
        break;
      }
      case '7days': {
        startDate = new Date(now);
        startDate.setDate(now.getDate() - 7);
        startDate.setHours(0, 0, 0, 0);
        break;
      }
      case '30days': {
        startDate = new Date(now);
        startDate.setDate(now.getDate() - 30);
        startDate.setHours(0, 0, 0, 0);
        break;
      }
      case 'custom': {
        // A7: custom with no dates picked would filter to nothing — show empty
        // list (with a hint in the UI) instead of silently unbounded "all"
        if (!customStart && !customEnd) return [];
        if (customStart) {
          const [sh, sm] = (customStartTime || '00:00').split(':').map(Number);
          startDate = new Date(customStart);
          startDate.setHours(sh || 0, sm || 0, 0, 0);
        }
        if (customEnd) {
          const [eh, em] = (customEndTime || '23:59').split(':').map(Number);
          endDate = new Date(customEnd);
          endDate.setHours(eh || 23, em || 59, 59, 999);
        }
        break;
      }
    }

    return transactions.filter(t => {
      const txDate = new Date(t.createdAt);
      if (startDate && txDate < startDate) return false;
      if (endDate && txDate > endDate) return false;
      if (selectedTillId !== 'all' && t.tillId !== selectedTillId) return false;
      if (selectedUserId !== 'all') {
        // Transaction.userId is the internal Int id; match via userName snapshot.
        const selectedUser = users.find(u => u.id === selectedUserId);
        // Legacy rows snapshot the username, newer ones the display name — match either
        if (selectedUser && t.userName !== selectedUser.name && t.userName !== selectedUser.username) return false;
      }
      return true;
    });
  }, [transactions, dateRange, customStart, customEnd, customStartTime, customEndTime, selectedTillId, selectedUserId, users, settings]);

  const totalFilteredSales = useMemo(() => {
    return filteredTransactions
      .filter(t => t.status !== 'voided')
      .reduce((sum, t) => addMoney(sum, t.total), 0);
  }, [filteredTransactions]);

  // Load consumption data when transaction is selected
  useEffect(() => {
    if (!selectedTransaction) {
      setConsumptionData(null);
      setConsumptionError(null);
      return;
    }

    const loadConsumption = async () => {
      setConsumptionLoading(true);
      setConsumptionError(null);
      try {
        const data = await getTransactionConsumption(selectedTransaction.id);
        setConsumptionData(data);
      } catch (error) {
        console.error('Failed to load consumption data:', error);
        setConsumptionError(error instanceof Error ? error.message : 'Failed to load consumption data');
      } finally {
        setConsumptionLoading(false);
      }
    };

    loadConsumption();
  }, [selectedTransaction]);

  const handleGenerateReceipt = (transaction: Transaction) => {
    setTransactionForReceipt(transaction);
    setShowReceiptModal(true);
  };

  const handleReceiptGenerated = (receipt: Receipt) => {
    // Optionally refresh data or show success message
    console.log('Receipt generated:', receipt.receiptNumber);
  };

  const handleGenerateInvoice = (transaction: Transaction) => {
    setTransactionForInvoice(transaction);
    setShowInvoiceModal(true);
  };

  const handleInvoiceGenerated = () => {
    onDataUpdate?.();
  };

  const handleViewInvoice = async (transaction: Transaction) => {
    if (!transaction.invoice) return;
    try {
      const response = await fetch(`${API_BASE}/api/invoices/${transaction.invoice.id}/pdf`, {
        method: 'GET',
        headers: getAuthHeaders(),
        credentials: 'include'
      });
      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        window.open(url, '_blank');
      } else if (response.status === 401) {
        console.error('Session expired. Please log in again.');
        window.location.href = '/login';
      } else {
        const errorData = await response.json().catch(() => ({ error: t('transactions.errors.unknownError') }));
        console.error('Failed to view invoice:', errorData.error);
      }
    } catch (error) {
      console.error('Failed to view invoice:', error);
    }
  };

  const handleViewReceipt = async (transaction: Transaction) => {
    if (!transaction.receipt) return;
    try {
      const headers = getAuthHeaders();
      const response = await fetch(`${API_BASE}/api/receipts/${transaction.receipt.id}/pdf`, {
        method: 'GET',
        headers: headers,
        credentials: 'include'
      });
      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        window.open(url, '_blank');
      } else if (response.status === 401) {
        // Session expired - redirect to login
        console.error('Session expired. Please log in again.');
        window.location.href = '/login';
      } else {
        const errorData = await response.json().catch(() => ({ error: t('transactions.errors.unknownError') }));
        console.error('Failed to view receipt:', errorData.error);
      }
    } catch (error) {
      console.error('Failed to view receipt:', error);
    }
  };

  const handleVoidTransaction = useCallback(() => {
    if (!selectedTransaction) return;
    setVoidReason('');
    setVoidError('');
    setShowVoidModal(true);
  }, [selectedTransaction]);

  const handleConfirmVoid = useCallback(async () => {
    if (!selectedTransaction || !voidReason.trim()) {
      setVoidError(t('transactions.void.reasonRequired'));
      return;
    }
    setIsVoiding(true);
    setVoidError('');
    try {
      await voidTransaction(selectedTransaction.id, voidReason.trim());
      setShowVoidModal(false);
      setSelectedTransaction(null);
      setVoidReason('');
      onDataUpdate?.();
    } catch (error) {
      setVoidError(error instanceof Error ? error.message : t('transactions.errors.voidFailed'));
    } finally {
      setIsVoiding(false);
    }
  }, [selectedTransaction, voidReason, onDataUpdate]);

  // Backend consumption check emits internal issue codes ('orphaned_reference',
  // 'recipe_item_zero_deduction:<item>'); show them human-readable, fall back to the raw code.
  const consumptionIssueLabel = (code: string): string => {
    const [key, name] = code.split(':');
    if (key === 'orphaned_reference') return t('transactions.details.issue.orphanedReference');
    if (key === 'recipe_item_zero_deduction') return t('transactions.details.issue.zeroDeduction', { name: name ?? '' });
    return code;
  };

const DATE_PRESETS: { key: DateRangePreset; labelKey: string }[] = [
    { key: 'today', labelKey: 'transactions.dateRange.today' },
    { key: 'yesterday', labelKey: 'transactions.dateRange.yesterday' },
    { key: '7days', labelKey: 'transactions.dateRange.last7Days' },
    { key: '30days', labelKey: 'transactions.dateRange.last30Days' },
    { key: 'custom', labelKey: 'transactions.dateRange.custom' },
];

const tillName = (id: number) => tills.find(tl => tl.id === id)?.name ?? String(id);
// ponytail: transaction wire userId stays Int (no publicId on that DTO), so
// user correlation goes through the denormalized userName; switch to id match
// if the backend ever exposes publicId on transactions.
const userName = (id: string) => users.find(u => u.id === id)?.name ?? id;

// Chips for non-default filters only (custom range, specific till/user).
const activeFilterChips = [
    ...(dateRange === 'custom' && customStart ? [{ label: `${t('transactions.filters.from')} ${formatDateOnly(customStart)}`, onRemove: () => setCustomStart('') }] : []),
    ...(dateRange === 'custom' && customEnd ? [{ label: `${t('transactions.filters.to')} ${formatDateOnly(customEnd)}`, onRemove: () => setCustomEnd('') }] : []),
    ...(selectedTillId !== 'all' ? [{ label: `${t('transactions.filters.till')}: ${tillName(selectedTillId)}`, onRemove: () => setSelectedTillId('all') }] : []),
    ...(selectedUserId !== 'all' ? [{ label: `${t('transactions.filters.user')}: ${userName(selectedUserId)}`, onRemove: () => setSelectedUserId('all') }] : []),
];

const handleClearFilters = () => {
    setDateRange('30days');
    setCustomStart('');
    setCustomEnd('');
    setCustomStartTime('00:00');
    setCustomEndTime('23:59');
    setSelectedTillId('all');
    setSelectedUserId('all');
};

return (
    <>
      <div className="h-full flex flex-col">
        <h2 className="text-2xl font-bold text-slate-300 mb-4 flex-shrink-0">{t('transactions.title')}</h2>
            
            <FilterBar
                chips={activeFilterChips}
                onClearAll={handleClearFilters}
            >
                <DateRangePresetTabs
                    presets={DATE_PRESETS.map(p => ({ key: p.key, label: t(p.labelKey) }))}
                    value={dateRange}
                    onChange={key => setDateRange(key as DateRangePreset)}
                />
                <FilterBarSelect
                    value={String(selectedTillId)}
                    onChange={v => setSelectedTillId(v === 'all' ? 'all' : Number(v))}
                    options={[
                        { value: 'all', label: t('transactions.allTills') },
                        ...tills.map(till => ({ value: String(till.id), label: till.name })),
                    ]}
                    ariaLabel={t('transactions.ariaLabels.filterByTill')}
                    title={t('transactions.filters.till')}
                />
                <FilterBarSelect
                    value={String(selectedUserId)}
                    onChange={v => setSelectedUserId(v)}
                    options={[
                        { value: 'all', label: t('transactions.allUsers') },
                        ...users.map(user => ({ value: String(user.id), label: user.name })),
                    ]}
                    ariaLabel={t('transactions.ariaLabels.filterByUser')}
                    title={t('transactions.filters.user')}
                />
                {dateRange === 'custom' && (
                    <FilterBarPopover label={t('transactions.dateRange.custom')}>
                        <div className="flex flex-wrap items-center gap-2">
                            <label htmlFor="custom-start-date" className="text-sm text-slate-400">{t('transactions.filters.from')}</label>
                            <input
                                id="custom-start-date"
                                type="date"
                                value={customStart}
                                onChange={e => setCustomStart(e.target.value)}
                                className="bg-slate-700 p-2 rounded-md text-sm"
                                aria-label={t('transactions.ariaLabels.filterBy', { filter: t('transactions.filters.from') })}
                            />
                            <input
                                id="custom-start-time"
                                type="time"
                                value={customStartTime}
                                onChange={e => setCustomStartTime(e.target.value)}
                                className="bg-slate-700 p-2 rounded-md text-sm"
                                aria-label={t('transactions.ariaLabels.startTime')}
                            />
                            <label htmlFor="custom-end-date" className="text-sm text-slate-400">{t('transactions.filters.to')}</label>
                            <input
                                id="custom-end-date"
                                type="date"
                                value={customEnd}
                                onChange={e => setCustomEnd(e.target.value)}
                                className="bg-slate-700 p-2 rounded-md text-sm"
                                aria-label={t('transactions.ariaLabels.filterBy', { filter: t('transactions.filters.to') })}
                            />
                            <input
                                id="custom-end-time"
                                type="time"
                                value={customEndTime}
                                onChange={e => setCustomEndTime(e.target.value)}
                                className="bg-slate-700 p-2 rounded-md text-sm"
                                aria-label={t('transactions.ariaLabels.endTime')}
                            />
                        </div>
                    </FilterBarPopover>
                )}
            </FilterBar>


            <div className="mb-2 text-slate-400 text-sm" aria-live="polite">
                {t('transactions.found', { count: filteredTransactions.length, total: formatCurrency(totalFilteredSales) })}
            </div>
            {dateRange === 'custom' && !customStart && !customEnd && (
                <p className="mb-2 text-slate-500 text-sm">{t('transactions.customHint')}</p>
            )}

            <div className="flex-grow grid grid-cols-1 md:grid-cols-2 gap-6 overflow-hidden">
                <div className="overflow-y-auto pr-2 space-y-2">
                    {filteredTransactions.length === 0 ? (
                        <p className="text-slate-500 text-center pt-8">{t('transactions.noTransactions')}</p>
                    ) : (
                        filteredTransactions.map((tx) => (
                            <div key={tx.id} className="flex flex-col">
                            <button
                                onClick={() => setSelectedTransaction(tx)}
                                className={`w-full text-left p-3 rounded-md transition ${selectedTransaction?.id === tx.id ? 'bg-amber-600 text-white' : 'bg-slate-900 hover:bg-slate-700'}`}
                                aria-label={t('transactions.ariaLabels.transactionDetails', { id: tx.id, total: formatCurrency(tx.total), user: tx.userName, till: tx.tillName })}
                            >
                                <div className="flex justify-between items-center">
                                    <span className="font-bold">{formatCurrency(tx.total)}</span>
                                    <span className={`text-xs ${selectedTransaction?.id === tx.id ? 'text-amber-100' : 'text-slate-400'}`}>{tx.tillName}</span>
                                </div>
                                <div className="flex justify-between items-center text-sm">
                                    <span className={selectedTransaction?.id === tx.id ? 'text-white' : 'text-slate-300'}>{tx.userName} ({normalizePaymentMethod(tx.paymentMethod)})</span>
                                    <span className={selectedTransaction?.id === tx.id ? 'text-amber-100' : 'text-slate-400'}>{formatDate(tx.createdAt)}</span>
                                </div>
                {tx.status === 'complimentary' && (
                  <div className="flex justify-between items-center text-xs mt-1">
                    <span className="text-purple-400">{t('transactions.details.complimentary')}</span>
                  </div>
                )}
                {tx.status === 'voided' && (
                  <div className="flex justify-between items-center text-xs mt-1">
                    <span className="text-red-400 font-semibold">{t('transactions.voided')}</span>
                    {tx.voidReason && (
                      <span className="text-red-300/70 text-xs truncate max-w-[60%]">{tx.voidReason}</span>
                    )}
                  </div>
                )}
                {tx.receipt && (
                  <div className="flex justify-between items-center text-xs mt-1">
                    {tx.receipt.status === 'draft' ? (
                      <span className="bg-amber-100 text-amber-800 px-2 py-0.5 rounded text-xs font-medium">
                        {t('transactions.details.draft')}
                      </span>
                    ) : (
                      <span className="bg-green-100 text-green-800 px-2 py-0.5 rounded text-xs font-medium">
                        {t('transactions.receipt', { id: tx.receipt.receiptNumber })}
                      </span>
                    )}
                  </div>
                )}
              </button>
                          </div>
                        ))
                    )}
                </div>
                <div className="bg-slate-900 rounded-lg p-4 overflow-y-auto">
                    {selectedTransaction ? (
                        <div>
                            <h4 className="font-bold text-lg text-amber-400 mb-2">
                                {selectedTransaction.receipt?.status === 'draft'
                                    ? t('transactions.details.draft')
                                    : selectedTransaction.receipt?.receiptNumber
                                        ? t('transactions.receipt', { id: selectedTransaction.receipt.receiptNumber })
                                        : t('transactions.details.transaction', { id: selectedTransaction.id })}
                            </h4>
                            <p className="text-sm text-slate-400 mb-4">{formatDate(selectedTransaction.createdAt)}</p>
                            {selectedTransaction.status === 'complimentary' && (
                                <div className="mb-4 bg-purple-900/30 border border-purple-700/50 rounded-md p-2 text-center">
                                    <span className="text-purple-400 font-semibold">{t('transactions.details.complimentary')}</span>
                                </div>
                            )}
                            {selectedTransaction.status === 'voided' && (
                                <div className="mb-4 bg-red-900/30 border border-red-700/50 rounded-md p-3">
                                    <div className="text-red-400 font-semibold text-center mb-1">{t('transactions.voided')}</div>
                                    {selectedTransaction.voidReason && (
                                        <div className="text-red-300/70 text-xs text-center">{selectedTransaction.voidReason}</div>
                                    )}
                                    {selectedTransaction.voidedAt && (
                                        <div className="text-red-300/50 text-xs text-center mt-1">
                                            {t('transactions.voidedAt', { date: formatDate(selectedTransaction.voidedAt) })}
                                        </div>
                                    )}
                                </div>
                            )}
                            <div className="space-y-2 mb-4">
                                {selectedTransaction.items.map((item, index) => (
                                    <div key={index} className="flex justify-between text-sm">
                                        <span>{item.quantity} x {item.name}</span>
                                        <span>{formatCurrency(multiplyMoney(item.price, item.quantity))}</span>
                                    </div>
                                ))}
                            </div>

                            <div className="border-t border-slate-700 pt-3 mb-4">
                                <div className="text-sm font-semibold text-slate-400 mb-2">{t('transactions.details.inventoryDeduction')}</div>
                                {consumptionLoading ? (
                                    <div className="text-sm text-slate-500">{t('transactions.details.loading')}</div>
                                ) : consumptionError ? (
                                    <div className="text-sm text-red-400">{consumptionError}</div>
                                ) : consumptionData ? (
                                    <>
                                        {consumptionData.verdict === 'ok' && (
                                            <div className="text-sm text-green-400 mb-2">
                                                {t('transactions.details.inventoryDeducted', { items: consumptionData.consumed.length, units: consumptionData.totalConsumed })}
                                            </div>
                                        )}
                                        {consumptionData.verdict === 'none_no_recipe' && (
                                            <div className="text-sm text-slate-500 mb-2">
                                                {t('transactions.details.noInventoryDeducted')}
                                            </div>
                                        )}
                                        {consumptionData.verdict === 'review' && (
                                            <div className="text-sm text-amber-400 mb-2">
                                                {t('transactions.details.review', { issues: consumptionData.issues.map(code => consumptionIssueLabel(code)).join(', ') })}
                                            </div>
                                        )}
                                        {consumptionData.consumed.length > 0 && (
                                            <div className="space-y-1">
                                                {consumptionData.consumed.map((row, idx) => (
                                                    <div key={idx} className="flex justify-between text-xs text-slate-400">
                                                        <span>
                                                            {row.quantity} x {row.stockItemName}
                                                            <span className="ml-2 text-slate-500">{t('transactions.details.from')} {row.productName}/{row.variantName}</span>
                                                            {row.estimated && (
                                                                <span className="ml-2 text-amber-500">{t('transactions.details.estimated')}</span>
                                                            )}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </>
                                ) : null}
                            </div>

            <div className="border-t border-slate-700 pt-2 space-y-1 text-sm">
              <div className="flex justify-between"><span>{t('transactions.details.subtotal')}</span><span>{formatCurrency(selectedTransaction.subtotal)}</span></div>
              <div className="flex justify-between"><span>{t('transactions.details.tax')}</span><span>{formatCurrency(selectedTransaction.tax)}</span></div>
              {selectedTransaction.discount > 0 && (
                <div className="flex justify-between text-purple-400">
                  <span>{t('transactions.details.discount')}</span>
                  <span>-{formatCurrency(selectedTransaction.discount)}</span>
                </div>
              )}
              {selectedTransaction.discountReason && (
                <div className="flex justify-between text-xs text-slate-500 italic">
                  <span>{t('transactions.details.discountReason')}:</span>
                  <span>{selectedTransaction.discountReason}</span>
                </div>
              )}
              <div className="flex justify-between"><span>{t('transactions.details.tip')}</span><span>{formatCurrency(selectedTransaction.tip)}</span></div>
              <div className="flex justify-between font-bold text-base mt-2"><span>{t('transactions.details.total')}</span><span>{formatCurrency(selectedTransaction.total)}</span></div>
            </div>
            
{/* Generate/View Receipt Button */}
<div className="mt-4 pt-4 border-t border-slate-700">
{selectedTransaction.receipt ? (
  selectedTransaction.receipt.status === 'draft' ? (
    // Draft receipt - open preview modal to issue
    <button
      onClick={() => handleGenerateReceipt(selectedTransaction)}
      className="w-full bg-amber-500 hover:bg-amber-400 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2"
      aria-label={t('receipts.preview.button')}
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
      {t('receipts.preview.button')}
    </button>
  ) : (
    // Issued receipt - view PDF
    <button
      onClick={() => handleViewReceipt(selectedTransaction)}
      className="w-full bg-green-600 hover:bg-green-500 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2"
      aria-label={t('receipts.view.title')}
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
      </svg>
      {t('receipts.view.button')}
    </button>
  )
) : selectedTransaction.invoice ? (
  // Issued invoice - view PDF
  <button
    onClick={() => handleViewInvoice(selectedTransaction)}
    className="w-full bg-green-600 hover:bg-green-500 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2"
    aria-label={t('invoices.view.button')}
  >
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
    </svg>
    {t('invoices.view.button')}
  </button>
) : (
  <div className="flex gap-2">
    <button
      onClick={() => handleGenerateReceipt(selectedTransaction)}
      className="flex-1 bg-amber-500 hover:bg-amber-400 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2"
      aria-label={t('receipts.generate.button')}
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
      {t('receipts.generate.button')}
    </button>
    <button
      onClick={() => handleGenerateInvoice(selectedTransaction)}
      className="flex-1 bg-blue-600 hover:bg-blue-500 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2"
      aria-label={t('invoices.generate.button')}
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h4M7 2h7a2 2 0 012 2v0M7 2a2 2 0 00-2 2v16a2 2 0 002 2h10a2 2 0 002-2V9l-7-7H7z" />
      </svg>
      {t('invoices.generate.button')}
    </button>
  </div>
)}
</div>

{/* Void Transaction Button - only for completed/complimentary transactions */}
{selectedTransaction.status === 'completed' || selectedTransaction.status === 'complimentary' ? (
  <div className="mt-3">
    <button
      onClick={handleVoidTransaction}
      className="w-full bg-red-600 hover:bg-red-500 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2"
      aria-label={t('transactions.ariaLabels.voidTransaction')}
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
      </svg>
      {t('transactions.void.button')}
    </button>
  </div>
) : null}
          </div>
                    ) : (
                        <p className="text-slate-500 text-center pt-16">{t('transactions.selectTransaction')}</p>
)}
</div>
</div>
</div>

{/* Receipt Generation Modal */}
<ReceiptGenerationModal
  isOpen={showReceiptModal}
  onClose={() => setShowReceiptModal(false)}
  transaction={transactionForReceipt}
  onReceiptGenerated={handleReceiptGenerated}
/>

{/* Invoice Generation Modal */}
<InvoiceGenerationModal
  isOpen={showInvoiceModal}
  onClose={() => setShowInvoiceModal(false)}
  transaction={transactionForInvoice}
  onInvoiceGenerated={handleInvoiceGenerated}
/>

{/* Void Transaction Confirmation Modal */}
{showVoidModal && selectedTransaction && (
  <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowVoidModal(false)}>
    <div className="bg-slate-800 rounded-lg p-6 max-w-md w-full mx-4 border border-slate-600" onClick={e => e.stopPropagation()}>
      <h3 className="text-lg font-bold text-red-400 mb-2">{t('transactions.void.title', { id: selectedTransaction.id })}</h3>
      <p className="text-sm text-slate-400 mb-1">
        {t('transactions.void.total')} <span className="text-white font-semibold">{formatCurrency(selectedTransaction.total)}</span>
      </p>
      <p className="text-sm text-slate-400 mb-4">
        {t('transactions.void.warning')}
      </p>
      <div className="mb-4">
        <label htmlFor="void-reason" className="block text-sm font-medium text-slate-300 mb-1">
          {t('transactions.void.reasonLabel')}
        </label>
        <textarea
          id="void-reason"
          value={voidReason}
          onChange={e => { setVoidReason(e.target.value); setVoidError(''); }}
          placeholder={t('transactions.void.reasonPlaceholder')}
          className="w-full bg-slate-900 p-3 rounded-md border border-slate-700 text-sm text-white placeholder-slate-500 resize-none"
          rows={3}
          autoFocus
        />
        {voidError && (
          <p className="text-red-400 text-xs mt-1">{voidError}</p>
        )}
      </div>
      <div className="flex gap-3">
        <button
          onClick={() => setShowVoidModal(false)}
          className="flex-1 bg-slate-600 hover:bg-slate-500 text-white font-medium py-2 px-4 rounded-md transition"
          disabled={isVoiding}
        >
          {t('transactions.void.cancel')}
        </button>
        <button
          onClick={handleConfirmVoid}
          className="flex-1 bg-red-600 hover:bg-red-500 text-white font-bold py-2 px-4 rounded-md transition disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={isVoiding || !voidReason.trim()}
        >
          {isVoiding ? t('transactions.void.confirming') : t('transactions.void.confirm')}
        </button>
      </div>
    </div>
  </div>
)}
</>
);
};
