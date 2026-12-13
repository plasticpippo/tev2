import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import { loadPersistedState } from '../utils/persistState';
import { deleteSale, getAllSales, notifyQueueChanged, QUEUE_CHANGED_EVENT, type QueuedSale } from '../utils/offlineStore';
import { runOfflinePump } from '../utils/offlinePump';
import { useToast } from '../contexts/ToastContext';

// Manager reconciliation panel (contract §9): queued offline sales with
// status and error, per-record Retry / Discard. Discard is Admin-only and
// requires a mandatory reason (mirrors the voidTransaction reason pattern).
export const OfflineSalesPanel: React.FC<{ currentUserRole?: string }> = ({ currentUserRole }) => {
  const { t } = useTranslation('pos');
  const { addToast } = useToast();
  const [records, setRecords] = useState<QueuedSale[]>([]);
  const [discardKey, setDiscardKey] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const isAdmin = currentUserRole === 'Admin';

  const refresh = useCallback(async () => {
    try {
      setRecords(await getAllSales(loadPersistedState().tenantSlug));
    } catch { /* IndexedDB unavailable */ }
  }, []);

  useEffect(() => {
    void refresh();
    const listener = () => { void refresh(); };
    window.addEventListener(QUEUE_CHANGED_EVENT, listener);
    window.addEventListener('focus', listener);
    return () => {
      window.removeEventListener(QUEUE_CHANGED_EVENT, listener);
      window.removeEventListener('focus', listener);
    };
  }, [refresh]);

  const retryAll = async () => {
    await runOfflinePump();
    void refresh();
  };

  const discard = async (key: string) => {
    if (!reason.trim()) {
      addToast(t('offline.discardReasonRequired'), 'error', 5000);
      return;
    }
    await deleteSale(key);
    setDiscardKey(null);
    setReason('');
    notifyQueueChanged();
    void refresh();
    addToast(t('offline.discardedToast'), 'info', 5000);
  };

  const statusLabel = (status: QueuedSale['status']): string =>
    status === 'failed' ? t('offline.statusFailed') : t('offline.statusPending');

  return (
    <div className="bg-slate-800 p-4 rounded-lg">
      <div className="flex justify-between items-center mb-3">
        <h2 className="text-lg font-bold text-slate-300">{t('offline.panelTitle')}</h2>
        {records.some(r => r.status === 'pending') && (
          <button
            type="button"
            onClick={() => { void retryAll(); }}
            className="min-h-11 px-3 rounded-md bg-slate-700 hover:bg-slate-600 text-white text-sm font-semibold transition"
          >
            {t('offline.retry')}
          </button>
        )}
      </div>
      {records.length === 0 ? (
        <p className="text-slate-400 text-sm text-center py-2">{t('offline.panelEmpty')}</p>
      ) : (
        <div className="space-y-2 max-h-60 overflow-y-auto">
          {records.map(record => (
            <div key={record.idempotencyKey} className="border border-slate-700 rounded-md p-2 text-sm">
              <div className="flex justify-between items-center gap-2">
                <span className="text-slate-300 font-semibold">
                  {String(record.payload.paymentMethod ?? '')} · {String(record.payload.subtotal ?? '')}
                </span>
                <span className={record.status === 'failed' ? 'text-red-400' : 'text-amber-300'}>
                  {statusLabel(record.status)}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                {format(new Date(record.createdAt), 'MMM dd, HH:mm')} · {record.idempotencyKey}
              </p>
              {record.lastError && <p className="text-xs text-red-400 mt-1">{record.lastError}</p>}
              <div className="flex gap-2 mt-2">
                {record.status === 'pending' && (
                  <button
                    type="button"
                    onClick={() => { void retryAll(); }}
                    className="min-h-11 px-3 rounded-md bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold transition"
                  >
                    {t('offline.retry')}
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => { setDiscardKey(record.idempotencyKey); setReason(''); }}
                    className="min-h-11 px-3 rounded-md bg-red-900/50 hover:bg-red-800 text-red-200 text-xs font-semibold transition"
                  >
                    {t('offline.discard')}
                  </button>
                )}
              </div>
              {discardKey === record.idempotencyKey && (
                <div className="mt-2">
                  <input
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={t('offline.discardReasonLabel')}
                    maxLength={200}
                    className="w-full bg-slate-900 p-2 rounded-md border border-slate-700 text-white text-xs mb-2"
                    aria-label={t('offline.discardReasonLabel')}
                  />
                  <button
                    type="button"
                    onClick={() => { void discard(record.idempotencyKey); }}
                    className="min-h-11 px-3 rounded-md bg-red-800 hover:bg-red-700 text-white text-xs font-semibold transition"
                  >
                    {t('offline.discard')}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
