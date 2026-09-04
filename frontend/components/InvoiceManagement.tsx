import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { Invoice, InvoiceStatus, PaginatedResponse } from '@shared/types';
import { formatCurrency, formatDate } from '../utils/formatting';
import * as invoiceService from '../services/invoiceService';
import { FormModal } from './ui/FormModal';
import { PageHeader } from './ui/PageHeader';

type GenerationStatus = 'pending' | 'processing' | 'completed' | 'failed';

interface InvoiceManagementProps {
    onDataUpdate?: () => void;
}

const STATUS_OPTIONS: InvoiceStatus[] = ['draft', 'issued', 'voided'];
const GENERATION_STATUS_OPTIONS: GenerationStatus[] = ['pending', 'processing', 'completed', 'failed'];

export const InvoiceManagement: React.FC<InvoiceManagementProps> = ({ onDataUpdate }) => {
    const { t } = useTranslation('admin');

    const [invoices, setInvoices] = useState<Invoice[]>([]);
    const [pagination, setPagination] = useState<PaginatedResponse<Invoice>['pagination']>({
        page: 1,
        limit: 20,
        totalItems: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPrevPage: false,
    });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);

    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<InvoiceStatus | 'all'>('all');
    const [generationStatusFilter, setGenerationStatusFilter] = useState<GenerationStatus | 'all'>('all');

    const [issuingId, setIssuingId] = useState<number | null>(null);
    const [retryingId, setRetryingId] = useState<number | null>(null);
    const [downloadingId, setDownloadingId] = useState<number | null>(null);
    const [voidTarget, setVoidTarget] = useState<Invoice | null>(null);
    const [voidReason, setVoidReason] = useState('');
    const [voidSubmitting, setVoidSubmitting] = useState(false);

    const fetchInvoices = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const result = await invoiceService.getInvoices({
                page: pagination.page,
                limit: 20,
                invoiceNumber: search || undefined,
                status: statusFilter === 'all' ? undefined : statusFilter,
                generationStatus: generationStatusFilter === 'all' ? undefined : generationStatusFilter,
                sortBy: 'createdAt',
                sortOrder: 'desc',
            });
            setInvoices(result.data);
            if (result.pagination) {
                setPagination(result.pagination);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : t('invoices.errors.fetchFailed'));
        } finally {
            setLoading(false);
        }
    }, [pagination.page, search, statusFilter, generationStatusFilter, t]);

    useEffect(() => {
        fetchInvoices();
    }, [fetchInvoices]);

    const handleIssue = async (invoice: Invoice) => {
        setIssuingId(invoice.id);
        setActionError(null);
        try {
            await invoiceService.issueInvoice(invoice.id);
            await fetchInvoices();
            onDataUpdate?.();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : t('invoices.errors.failedToIssue'));
        } finally {
            setIssuingId(null);
        }
    };

    const handleRetry = async (invoice: Invoice) => {
        setRetryingId(invoice.id);
        setActionError(null);
        try {
            await invoiceService.retryInvoiceGeneration(invoice.id);
            await fetchInvoices();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : t('invoices.errors.failedToRetry'));
        } finally {
            setRetryingId(null);
        }
    };

    const handleDownload = async (invoice: Invoice) => {
        setDownloadingId(invoice.id);
        setActionError(null);
        try {
            await invoiceService.downloadInvoicePdf(invoice);
        } catch (err) {
            setActionError(err instanceof Error ? err.message : t('invoices.errors.failedToDownload'));
        } finally {
            setDownloadingId(null);
        }
    };

    const handleVoid = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!voidTarget) return;
        setVoidSubmitting(true);
        setActionError(null);
        try {
            await invoiceService.voidInvoice(voidTarget.id, { reason: voidReason });
            setVoidTarget(null);
            setVoidReason('');
            await fetchInvoices();
            onDataUpdate?.();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : t('invoices.errors.failedToVoid'));
        } finally {
            setVoidSubmitting(false);
        }
    };

    const statusBadgeClass = (status: InvoiceStatus) => {
        switch (status) {
            case 'issued':
                return 'bg-green-600 text-white';
            case 'draft':
                return 'bg-amber-600 text-white';
            case 'voided':
                return 'bg-red-700 text-white';
            default:
                return 'bg-slate-600 text-white';
        }
    };

    const generationBadgeClass = (status: string) => {
        switch (status) {
            case 'completed':
                return 'bg-green-900/50 text-green-300 border border-green-700/50';
            case 'failed':
                return 'bg-red-900/50 text-red-300 border border-red-700/50';
            default:
                return 'bg-slate-900/50 text-slate-300 border border-slate-700';
        }
    };

    return (
        <div className="max-w-7xl mx-auto">
            <PageHeader
                title={t('invoices.title')}
                description={t('invoices.description')}
            >
                <div className="flex flex-wrap gap-3 items-end">
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">{t('invoices.filters.number')}</label>
                        <input
                            type="text"
                            value={search}
                            onChange={(e) => { setSearch(e.target.value); setPagination((p) => ({ ...p, page: 1 })); }}
                            placeholder={t('invoices.filters.numberPlaceholder')}
                            className="bg-slate-800 border border-slate-700 rounded-md px-3 py-2 text-sm text-white w-48"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">{t('invoices.filters.status')}</label>
                        <select
                            value={statusFilter}
                            onChange={(e) => { setStatusFilter(e.target.value as InvoiceStatus | 'all'); setPagination((p) => ({ ...p, page: 1 })); }}
                            className="bg-slate-800 border border-slate-700 rounded-md px-3 py-2 text-sm text-white"
                        >
                            <option value="all">{t('invoices.filters.all')}</option>
                            {STATUS_OPTIONS.map((status) => (
                                <option key={status} value={status}>{t(`invoices.status.${status}`)}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">{t('invoices.filters.generationStatus')}</label>
                        <select
                            value={generationStatusFilter}
                            onChange={(e) => { setGenerationStatusFilter(e.target.value as GenerationStatus | 'all'); setPagination((p) => ({ ...p, page: 1 })); }}
                            className="bg-slate-800 border border-slate-700 rounded-md px-3 py-2 text-sm text-white"
                        >
                            <option value="all">{t('invoices.filters.all')}</option>
                            {GENERATION_STATUS_OPTIONS.map((status) => (
                                <option key={status} value={status}>{t(`invoices.generationStatus.${status}`)}</option>
                            ))}
                        </select>
                    </div>
                    <button
                        onClick={() => fetchInvoices()}
                        className="bg-slate-700 hover:bg-slate-600 text-white font-semibold py-2 px-4 rounded-md transition text-sm min-h-11"
                    >
                        {t('invoices.filters.refresh')}
                    </button>
                </div>
            </PageHeader>

            {error && <div className="mb-4 p-3 bg-red-900/40 border border-red-700/50 rounded-md text-red-300 text-sm">{error}</div>}
            {actionError && <div className="mb-4 p-3 bg-red-900/40 border border-red-700/50 rounded-md text-red-300 text-sm">{actionError}</div>}

            {loading ? (
                <div className="text-slate-400 py-10 text-center">{t('invoices.loading')}</div>
            ) : invoices.length === 0 ? (
                <div className="text-slate-400 py-10 text-center">{t('invoices.empty')}</div>
            ) : (
                <div className="overflow-x-auto rounded-lg border border-slate-700">
                    <table className="w-full text-sm">
                        <thead className="bg-slate-800 text-slate-300">
                            <tr>
                                <th className="px-3 py-2 text-left font-semibold">{t('invoices.table.number')}</th>
                                <th className="px-3 py-2 text-left font-semibold">{t('invoices.table.customer')}</th>
                                <th className="px-3 py-2 text-right font-semibold">{t('invoices.table.total')}</th>
                                <th className="px-3 py-2 text-left font-semibold">{t('invoices.table.status')}</th>
                                <th className="px-3 py-2 text-left font-semibold">{t('invoices.table.issuedAt')}</th>
                                <th className="px-3 py-2 text-left font-semibold">{t('invoices.table.dueDate')}</th>
                                <th className="px-3 py-2 text-left font-semibold">{t('invoices.table.generation')}</th>
                                <th className="px-3 py-2 text-right font-semibold">{t('invoices.table.actions')}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                            {invoices.map((invoice) => (
                                <tr key={invoice.id} className="hover:bg-slate-800/60">
                                    <td className="px-3 py-2 font-mono text-white">{invoice.invoiceNumber}</td>
                                    <td className="px-3 py-2 text-slate-300">{invoice.customerSnapshot?.name ?? '—'}</td>
                                    <td className="px-3 py-2 text-right text-white font-semibold">{formatCurrency(invoice.total)}</td>
                                    <td className="px-3 py-2">
                                        <span className={`px-2 py-1 rounded text-xs font-semibold ${statusBadgeClass(invoice.status)}`}>
                                            {t(`invoices.status.${invoice.status}`)}
                                        </span>
                                    </td>
                                    <td className="px-3 py-2 text-slate-300">{invoice.issuedAt ? formatDate(invoice.issuedAt) : '—'}</td>
                                    <td className="px-3 py-2 text-slate-300">{invoice.dueDate ? formatDate(invoice.dueDate) : '—'}</td>
                                    <td className="px-3 py-2">
                                        <span className={`px-2 py-1 rounded text-xs ${generationBadgeClass(invoice.generationStatus)}`}>
                                            {t(`invoices.generationStatus.${invoice.generationStatus}`, invoice.generationStatus)}
                                        </span>
                                    </td>
                                    <td className="px-3 py-2 text-right whitespace-nowrap">
                                        {invoice.status === 'draft' && (
                                            <button
                                                onClick={() => handleIssue(invoice)}
                                                disabled={issuingId === invoice.id}
                                                className="bg-green-600 hover:bg-green-500 disabled:bg-gray-600 text-white text-xs font-bold px-2 py-1 rounded transition mr-1"
                                            >
                                                {issuingId === invoice.id ? t('invoices.actions.issuing') : t('invoices.actions.issue')}
                                            </button>
                                        )}
                                        {(invoice.generationStatus === 'failed' || (invoice.generationStatus === 'pending' && invoice.status === 'issued')) && (
                                            <button
                                                onClick={() => handleRetry(invoice)}
                                                disabled={retryingId === invoice.id}
                                                className="bg-amber-600 hover:bg-amber-500 disabled:bg-gray-600 text-white text-xs font-bold px-2 py-1 rounded transition mr-1"
                                            >
                                                {retryingId === invoice.id ? t('invoices.actions.retrying') : t('invoices.actions.retry')}
                                            </button>
                                        )}
                                        {invoice.status !== 'voided' && (
                                            <button
                                                onClick={() => handleDownload(invoice)}
                                                disabled={downloadingId === invoice.id}
                                                className="bg-blue-600 hover:bg-blue-500 disabled:bg-gray-600 text-white text-xs font-bold px-2 py-1 rounded transition mr-1"
                                            >
                                                {downloadingId === invoice.id ? t('invoices.actions.downloading') : t('invoices.actions.download')}
                                            </button>
                                        )}
                                        {invoice.status === 'issued' && (
                                            <button
                                                onClick={() => { setVoidTarget(invoice); setVoidReason(''); }}
                                                className="bg-red-700 hover:bg-red-600 text-white text-xs font-bold px-2 py-1 rounded transition"
                                            >
                                                {t('invoices.actions.void')}
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {(pagination.hasPrevPage || pagination.hasNextPage) && (
                <div className="flex justify-between items-center mt-4">
                    <button
                        onClick={() => setPagination((p) => ({ ...p, page: Math.max(1, p.page - 1) }))}
                        disabled={!pagination.hasPrevPage}
                        className="bg-slate-700 hover:bg-slate-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-2 px-4 rounded-md transition text-sm min-h-11"
                    >
                        {t('invoices.pagination.prev')}
                    </button>
                    <span className="text-sm text-slate-400">
                        {t('invoices.pagination.page', { page: pagination.page, total: pagination.totalPages || 1 })}
                    </span>
                    <button
                        onClick={() => setPagination((p) => ({ ...p, page: p.page + 1 }))}
                        disabled={!pagination.hasNextPage}
                        className="bg-slate-700 hover:bg-slate-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-2 px-4 rounded-md transition text-sm min-h-11"
                    >
                        {t('invoices.pagination.next')}
                    </button>
                </div>
            )}

            {voidTarget && (
                <FormModal
                    title={t('invoices.void.title', { number: voidTarget.invoiceNumber })}
                    onSubmit={handleVoid}
                    onClose={() => setVoidTarget(null)}
                    submitting={voidSubmitting}
                    submitLabel={t('invoices.void.confirm')}
                >
                    <div className="mb-4">
                        <label className="block text-sm text-slate-300 mb-2">{t('invoices.void.reason')}</label>
                        <textarea
                            value={voidReason}
                            onChange={(e) => setVoidReason(e.target.value)}
                            required
                            maxLength={500}
                            rows={3}
                            className="w-full bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-white text-sm"
                            placeholder={t('invoices.void.reasonPlaceholder')}
                        />
                    </div>
                </FormModal>
            )}
        </div>
    );
};

export default InvoiceManagement;
