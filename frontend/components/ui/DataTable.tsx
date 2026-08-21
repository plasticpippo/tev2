import React from 'react';
import { useTranslation } from 'react-i18next';
import ErrorMessage from '../ErrorMessage';
import { EmptyState } from './EmptyState';

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  render: (row: T) => React.ReactNode;
  className?: string;
  hideOnMobile?: boolean;
  mobileLabel?: string;
}

interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  error?: string | null;
  emptyMessage?: string;
  onRetry?: () => void;
  emptyAction?: React.ReactNode;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  error,
  emptyMessage,
  onRetry,
  emptyAction,
}: DataTableProps<T>) {
  const { t } = useTranslation('common');

  if (loading) {
    return (
      <div className="space-y-2" aria-busy="true" aria-label={t('buttons.loading')}>
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="bg-slate-800 rounded-md h-14 animate-pulse" />
        ))}
      </div>
    );
  }

  if (error) {
    return <ErrorMessage message={error} showRetry={!!onRetry} onRetry={onRetry} />;
  }

  if (rows.length === 0) {
    return <EmptyState message={emptyMessage ?? t('noResults', { defaultValue: 'No results found' })} action={emptyAction} />;
  }

  const mobileColumns = columns.filter((col) => !col.hideOnMobile);

  return (
    <>
      {/* Desktop / tablet: real table */}
      <div className="hidden md:block overflow-x-auto rounded-lg border border-slate-700">
        <table className="w-full text-sm">
          <thead className="bg-slate-900">
            <tr>
              {columns.map((col) => (
                <th key={col.key} scope="col" className={`px-4 py-3 text-left font-semibold text-slate-300 ${col.className ?? ''}`}>
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {rows.map((row) => (
              <tr key={rowKey(row)} className="hover:bg-slate-800/50">
                {columns.map((col) => (
                  <td key={col.key} className={`px-4 py-3 align-middle ${col.className ?? ''}`}>
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile: stacked cards */}
      <div className="md:hidden space-y-2">
        {rows.map((row) => (
          <div key={rowKey(row)} className="bg-slate-800 rounded-md p-4 space-y-1">
            {mobileColumns.map((col) => (
              <div key={col.key} className="flex justify-between gap-3 text-sm">
                {col.mobileLabel && <span className="text-slate-500 shrink-0">{col.mobileLabel}</span>}
                <span className="text-right min-w-0">{col.render(row)}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
