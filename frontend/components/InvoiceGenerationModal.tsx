import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Transaction, Customer, Invoice } from '../../shared/types';
import { formatCurrency } from '../utils/formatting';
import { getCustomers, searchCustomers } from '../services/receiptService';
import { createInvoice, issueInvoice, downloadInvoicePdf, getInvoiceByTransactionId } from '../services/invoiceService';

interface InvoiceGenerationModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  onInvoiceGenerated?: (invoice: Invoice) => void;
}

export const InvoiceGenerationModal: React.FC<InvoiceGenerationModalProps> = ({
  isOpen,
  onClose,
  transaction,
  onInvoiceGenerated,
}) => {
  const { t } = useTranslation('admin');

  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [searching, setSearching] = useState(false);
  const [notes, setNotes] = useState('');
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedInvoice, setIssuedInvoice] = useState<Invoice | null>(null);
  const searchTimer = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setCustomerQuery('');
      setCustomerResults([]);
      setSelectedCustomer(null);
      setNotes('');
      setError(null);
      setIssuedInvoice(null);
      setIsWorking(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || issuedInvoice) return;

    let cancelled = false;

    if (searchTimer.current) {
      clearTimeout(searchTimer.current);
    }

    searchTimer.current = setTimeout(async () => {
      setSearching(true);
      try {
        const results = customerQuery.trim().length >= 2
          ? await searchCustomers(customerQuery.trim(), 20)
          // getCustomers returns the raw { customers, pagination } payload despite its declared type
          : await getCustomers({ page: 1, pageSize: 20 }).then((r) => (r as { customers?: Customer[] }).customers || []);
        if (!cancelled) setCustomerResults(results);
      } catch {
        if (!cancelled) setCustomerResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      if (searchTimer.current) {
        clearTimeout(searchTimer.current);
      }
    };
  }, [isOpen, customerQuery, issuedInvoice]);

  if (!isOpen || !transaction) return null;

  const handleCreateAndIssue = async () => {
    if (!selectedCustomer) {
      setError(t('invoices.modal.customerRequired'));
      return;
    }

    setIsWorking(true);
    setError(null);
    try {
      // Reuse a draft left behind by a previous failed attempt - the backend
      // allows only one invoice per transaction, so a second createInvoice
      // would fail with a conflict
      const existing = await getInvoiceByTransactionId(transaction.id).catch(() => null);
      const draft =
        existing?.status === 'draft'
          ? existing
          : await createInvoice({
              transactionId: transaction.id,
              customerId: selectedCustomer.id,
              notes: notes.trim() || null,
            });
      const issued = await issueInvoice(draft.id, {
        customerId: selectedCustomer.id,
        notes: notes.trim() || null,
      });
      setIssuedInvoice(issued);
      onInvoiceGenerated?.(issued);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('invoices.modal.issueFailed'));
    } finally {
      setIsWorking(false);
    }
  };

  const handleDownload = async () => {
    if (!issuedInvoice) return;
    try {
      await downloadInvoicePdf(issuedInvoice);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('invoices.modal.downloadFailed'));
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 p-4">
      <div className="bg-slate-800 rounded-lg shadow-xl w-full max-w-md p-6 border border-slate-700 max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-bold text-amber-400">{t('invoices.modal.title')}</h2>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white text-3xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition"
            aria-label={t('invoices.modal.close')}
          >
            &times;
          </button>
        </div>

        {issuedInvoice ? (
          <div className="text-center py-4">
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-green-600/20 border-2 border-green-500 flex items-center justify-center">
              <svg className="w-8 h-8 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <p className="text-white font-bold text-lg mb-1">
              {t('invoices.modal.successTitle', { number: issuedInvoice.invoiceNumber })}
            </p>
            <p className="text-slate-400 text-sm mb-6">{t('invoices.modal.successNote')}</p>
            <div className="flex gap-3">
              <button
                onClick={handleDownload}
                className="flex-1 bg-blue-600 hover:bg-blue-500 text-white font-bold py-3 rounded-md transition"
              >
                {t('invoices.modal.downloadPdf')}
              </button>
              <button
                onClick={onClose}
                className="flex-1 bg-slate-600 hover:bg-slate-500 text-white font-bold py-3 rounded-md transition"
              >
                {t('invoices.modal.closeButton')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="mb-4 p-3 bg-slate-900/60 border border-slate-700 rounded-md">
              <p className="text-sm text-slate-400">{t('invoices.modal.transaction')}</p>
              <p className="text-white font-semibold">
                #{transaction.id} — {formatCurrency(transaction.total)}
              </p>
            </div>

            <div className="mb-4">
              <label className="block text-slate-300 font-medium mb-2">{t('invoices.modal.customer')}</label>
              {selectedCustomer ? (
                <div className="flex items-center justify-between gap-2 p-2 rounded-md bg-slate-900 border border-blue-700/50">
                  <div className="min-w-0">
                    <p className="text-white font-semibold truncate">{selectedCustomer.name}</p>
                    <p className="text-xs text-slate-400 truncate">
                      {[selectedCustomer.vatNumber, selectedCustomer.email, selectedCustomer.city].filter(Boolean).join(' · ') || '—'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedCustomer(null)}
                    className="text-slate-400 hover:text-white text-xl w-9 h-9 min-h-9 min-w-9 flex items-center justify-center rounded-full hover:bg-slate-700 transition"
                    aria-label={t('invoices.modal.changeCustomer')}
                  >
                    &times;
                  </button>
                </div>
              ) : (
                <>
                  <input
                    type="text"
                    value={customerQuery}
                    onChange={(e) => setCustomerQuery(e.target.value)}
                    placeholder={t('invoices.modal.customerSearchPlaceholder')}
                    className="w-full bg-slate-900 p-2 rounded-md border border-slate-700 text-white text-sm mb-2"
                    maxLength={100}
                  />
                  {searching && <p className="text-xs text-slate-500 mb-1">{t('invoices.modal.searching')}</p>}
                  {!searching && customerResults.length === 0 && (
                    <p className="text-xs text-slate-500">{t('invoices.modal.noResults')}</p>
                  )}
                  <div className="max-h-44 overflow-y-auto border border-slate-700 rounded-md">
                    {customerResults.map((customer) => (
                      <button
                        key={customer.id}
                        type="button"
                        onClick={() => setSelectedCustomer(customer)}
                        className="w-full text-left px-3 py-2 hover:bg-slate-700 text-sm flex justify-between gap-2 items-center border-b border-slate-700/50 last:border-b-0"
                      >
                        <span className="text-white truncate">{customer.name}</span>
                        <span className="text-xs text-slate-400 truncate flex-shrink-0 max-w-[45%]">
                          {customer.vatNumber || customer.email || customer.phone || ''}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="mb-4">
              <label className="block text-slate-300 font-medium mb-2">{t('invoices.modal.notes')}</label>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('invoices.modal.notesPlaceholder')}
                rows={2}
                maxLength={1000}
                className="w-full bg-slate-900 p-2 rounded-md border border-slate-700 text-white text-sm resize-none"
              />
            </div>

            {error && (
              <p className="text-red-400 text-sm mb-4" role="alert">{error}</p>
            )}

            <div className="flex gap-3">
              <button
                onClick={handleCreateAndIssue}
                disabled={isWorking || !selectedCustomer}
                className={`flex-1 ${isWorking || !selectedCustomer ? 'bg-gray-500 cursor-not-allowed' : 'bg-green-600 hover:bg-green-500'} text-white font-bold py-3 rounded-md transition flex items-center justify-center gap-2`}
              >
                {isWorking && (
                  <svg className="animate-spin h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                )}
                {t('invoices.modal.createAndIssue')}
              </button>
              <button
                onClick={onClose}
                disabled={isWorking}
                className="flex-1 bg-slate-600 hover:bg-slate-500 disabled:opacity-50 text-white font-bold py-3 rounded-md transition"
              >
                {t('invoices.modal.cancel')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
