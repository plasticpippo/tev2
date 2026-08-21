# Phase 4 — DataTable + usePaginatedList (consistent lists, mobile cards)

**Outcome:** One table implementation across the admin panel. Tables render as real `<table>` on ≥ md viewports and stacked cards on mobile — the mobile experience pass for every list at once. Server-side pagination logic exists once instead of copy-pasted.

## 1. `frontend/components/ui/DataTable.tsx`

```tsx
import React from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorMessage } from '../ErrorMessage';
import { EmptyState } from './EmptyState';

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  render: (row: T) => React.ReactNode;
  className?: string;        // th/td classes (e.g. 'text-right')
  hideOnMobile?: boolean;    // column dropped from mobile card entirely
  mobileLabel?: string;      // label prefix shown in mobile card ("Name:")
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
  columns, rows, rowKey, loading, error, emptyMessage, onRetry, emptyAction,
}: DataTableProps<T>) {
  const { t } = useTranslation('common');

  if (loading) {
    return (
      <div className="space-y-2" aria-busy="true" aria-label={t('common.loading')}>
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="bg-slate-800 rounded-md h-14 animate-pulse" />
        ))}
      </div>
    );
  }

  if (error) {
    return <ErrorMessage message={error} onRetry={onRetry} />;
  }

  if (rows.length === 0) {
    return <EmptyState message={emptyMessage ?? t('common.noResults')} action={emptyAction} />;
  }

  const mobileColumns = columns.filter((c) => !c.hideOnMobile);

  return (
    <>
      {/* Desktop / tablet: real table */}
      <div className="hidden md:block overflow-x-auto rounded-lg border border-slate-700">
        <table className="w-full text-sm">
          <thead className="bg-slate-900">
            <tr>
              {columns.map((col) => (
                <th key={col.key} scope="col"
                    className={`px-4 py-3 text-left font-semibold text-slate-300 ${col.className ?? ''}`}>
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
                {col.mobileLabel && (
                  <span className="text-slate-500 shrink-0">{col.mobileLabel}</span>
                )}
                <span className="text-right">{col.render(row)}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
```

Notes:
- Sticky-header variant for very long lists: add `sticky top-0` to `thead` (already the pattern in `CustomerManagement`).
- Per-row action buttons go in a last column `render` with `title` tooltips and `min-h-11 min-w-11` targets — same as today's best pages.
- `ErrorMessage` prop names must be checked against the existing component's API at implementation time (`message`/`onRetry` vs children) and adapted.

## 2. `frontend/hooks/usePaginatedList.ts` — the CustomerManagement pattern, extracted once

```ts
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, getAuthHeaders } from '../services/apiBase';

export interface PaginationState {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

interface Options<T> {
  endpoint: string;                    // '/api/customers'
  pageSize?: number;                   // default 20
  debounceMs?: number;                 // default 300
  extraFilters?: Record<string, string | undefined>;
  parse?: (raw: any) => { data: T[]; pagination: Partial<PaginationState> };
}

export function usePaginatedList<T>(options: Options<T>) {
  // state: rows, pagination, loading, error, search, debouncedSearch, filters
  //
  // - 300ms debounce on `search` -> sets debouncedSearch and resets page to 1
  //   (identical to CustomerManagement's searchTimeoutRef effect)
  // - fetch(params): URLSearchParams { page, limit, search, ...extraFilters }
  //   -> fetch(apiUrl(`${endpoint}?${params}`), { headers: getAuthHeaders(), credentials: 'include' })
  //   -> parse() ?? default: { data: raw.data ?? raw.customers ?? [], pagination: raw.pagination }
  //      normalizes page|limit|totalCount|totalItems field variants
  // - refresh(): re-runs fetch (used after mutations, together with notifyUpdates())
  //
  // returns {
  //   rows, pagination, loading, error,
  //   search, setSearch, setPage, setPageSize,
  //   setFilter(key, value),   // resets page to 1
  //   refresh,
  //   paginationControlsProps  // feeds analytics/PaginationControls directly:
  //   //   { metadata: { totalCount, totalPages, currentPage, hasNextPage, hasPrevPage },
  //   //     onPageChange, onLimitChange, currentLimit }
  // }
}
```

`paginationControlsProps` maps onto the existing `analytics/PaginationControls` metadata shape so the existing component is **reused, not rewritten**.

The endpoint can also be a function of filters if a list needs it: `endpoint: (filters) => '/api/receipts'` — implementation decides; keep it simple (string) unless Receipts needs otherwise.

## 3. Migration order

| Step | Page | Change |
|---|---|---|
| 1 | `CustomerManagement` | refactor onto `usePaginatedList` — proves parity with the reference implementation |
| 2 | `ReceiptManagement` | onto `usePaginatedList` + `DataTable`; 5+ filters collapse into a "Filters" toggle on mobile |
| 3 | `VarianceReportPanel` | onto `usePaginatedList` (it already self-fetches) |
| 4 | `InventoryCountPanel` | onto `usePaginatedList` |
| 5 | `Products`, `Users`, `StockItems`, `Categories`, `Tills` | render via `DataTable` with **local** filtering (small collections keep flowing in as props — no data-layer rewrite, per out-of-scope decision) |
| 6 | `TransactionHistory` | `DataTable` for the transaction list, keep existing filters |

## 4. Verification

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
```
Manual: check Products/Customers/Receipts on mobile viewport (375px) — cards render, no horizontal scroll; page-size selector works; search debounce resets page; pagination ellipsis behave.
