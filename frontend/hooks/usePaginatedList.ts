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

export type ListFilters = Record<string, string | undefined>;

interface UsePaginatedListOptions<T> {
  /** API path starting with /api, e.g. '/api/customers' */
  endpoint: string;
  pageSize?: number;
  debounceMs?: number;
  /** Extra query params (search is handled separately); setting a filter resets page to 1 */
  initialFilters?: ListFilters;
  /** Fallback error message when the server doesn't send one */
  errorMessage?: string;
  /**
   * Normalize non-standard responses. Default handles { data | customers | receipts, pagination }
   * with page|limit|pageSize and totalCount|totalItems field variants.
   */
  parse?: (raw: any) => { data: T[]; pagination: Partial<PaginationState> };
}

const DEFAULT_PAGE_SIZE = 20;
const DEFAULT_DEBOUNCE_MS = 300;

function defaultParse<T>(raw: any): { data: T[]; pagination: Partial<PaginationState> } {
  const data: T[] = raw?.data ?? raw?.customers ?? raw?.receipts ?? [];
  const p = raw?.pagination ?? {};
  return {
    data,
    pagination: {
      page: p.page ?? 1,
      pageSize: p.limit ?? p.pageSize ?? DEFAULT_PAGE_SIZE,
      totalItems: p.totalCount ?? p.totalItems ?? 0,
      totalPages: p.totalPages ?? 0,
      hasNextPage: p.hasNextPage ?? false,
      hasPrevPage: p.hasPrevPage ?? false,
    },
  };
}

export function usePaginatedList<T>(options: UsePaginatedListOptions<T>) {
  const {
    endpoint,
    pageSize: initialPageSize = DEFAULT_PAGE_SIZE,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    initialFilters = {},
    errorMessage,
    parse = defaultParse,
  } = options;

  const [rows, setRows] = useState<T[]>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    page: 1,
    pageSize: initialPageSize,
    totalItems: 0,
    totalPages: 0,
    hasNextPage: false,
    hasPrevPage: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filters, setFilters] = useState<ListFilters>(initialFilters);

  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);

  // Debounce search and reset to first page
  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    searchTimeoutRef.current = setTimeout(() => {
      setDebouncedSearch(search);
      setPagination((prev) => ({ ...prev, page: 1 }));
    }, debounceMs);

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [search, debounceMs]);

  const fetchRows = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);

    try {
      const params = new URLSearchParams();
      params.append('page', String(pagination.page));
      params.append('limit', String(pagination.pageSize));
      if (debouncedSearch) {
        params.append('search', debouncedSearch);
      }
      Object.entries(filters).forEach(([key, value]) => {
        if (value !== undefined && value !== '') {
          params.append(key, value);
        }
      });

      const response = await fetch(apiUrl(`${endpoint}?${params.toString()}`), {
        method: 'GET',
        headers: getAuthHeaders(),
        credentials: 'include',
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || errorMessage || 'Failed to load data');
      }

      const raw = await response.json();
      if (requestId !== requestIdRef.current) {
        return; // a newer request has superseded this one
      }
      const parsed = parse(raw);
      setRows(parsed.data);
      setPagination((prev) => ({ ...prev, ...parsed.pagination }));
    } catch (err) {
      if (requestId !== requestIdRef.current) {
        return;
      }
      setError(err instanceof Error ? err.message : errorMessage || 'Failed to load data');
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [endpoint, pagination.page, pagination.pageSize, debouncedSearch, filters, errorMessage, parse]);

  useEffect(() => {
    fetchRows();
  }, [fetchRows]);

  const setPage = useCallback((page: number) => {
    setPagination((prev) => ({ ...prev, page }));
  }, []);

  const setPageSize = useCallback((pageSize: number) => {
    setPagination((prev) => ({ ...prev, page: 1, pageSize }));
  }, []);

  const setFilter = useCallback((key: string, value: string | undefined) => {
    setPagination((prev) => ({ ...prev, page: 1 }));
    setFilters((prev) => ({ ...prev, [key]: value }));
  }, []);

  const refresh = useCallback(() => {
    fetchRows();
  }, [fetchRows]);

  // Adapter for analytics/PaginationControls
  const paginationControlsProps = {
    metadata: {
      totalCount: pagination.totalItems,
      totalPages: pagination.totalPages,
      currentPage: pagination.page,
      hasNextPage: pagination.hasNextPage,
      hasPrevPage: pagination.hasPrevPage,
    },
    onPageChange: setPage,
    onLimitChange: setPageSize,
    currentLimit: pagination.pageSize,
  };

  return {
    rows,
    pagination,
    loading,
    error,
    search,
    setSearch,
    filters,
    setFilter,
    setPage,
    setPageSize,
    refresh,
    paginationControlsProps,
  };
}
