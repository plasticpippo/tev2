import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { usePaginatedList } from '../../hooks/usePaginatedList';

const fetchMock = vi.fn();

describe('usePaginatedList', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const paginatedPayload = (page: number, limit: number, total: number) => ({
    customers: Array.from({ length: limit }, (_, i) => ({ id: (page - 1) * limit + i + 1, name: `C${(page - 1) * limit + i + 1}` })),
    pagination: { page, limit, totalCount: total, totalPages: Math.ceil(total / limit), hasNextPage: page < Math.ceil(total / limit), hasPrevPage: page > 1 },
  });

  it('fetches with page/limit params and normalizes the response', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => paginatedPayload(1, 20, 45),
    });

    const { result } = renderHook(() => usePaginatedList<{ id: number; name: string }>({ endpoint: '/api/customers' }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('/api/customers?');
    expect(url).toContain('page=1');
    expect(url).toContain('limit=20');
    expect(result.current.rows).toHaveLength(20);
    expect(result.current.pagination.totalItems).toBe(45);
    expect(result.current.pagination.hasNextPage).toBe(true);
  });

  it('sends search only after the debounce and resets page to 1', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue({ ok: true, json: async () => paginatedPayload(1, 20, 45) });

    const { result } = renderHook(() => usePaginatedList<{ id: number }>({ endpoint: '/api/x', debounceMs: 300 }));

    // initial load
    await vi.waitFor(() => expect(result.current.loading).toBe(false));
    fetchMock.mockClear();

    act(() => {
      result.current.setPage(3);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    fetchMock.mockClear();

    act(() => {
      result.current.setSearch('alu');
    });
    // not yet fired
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    const lastUrl = fetchMock.mock.calls.at(-1)![0] as string;
    expect(lastUrl).toContain('search=alu');
    expect(lastUrl).toContain('page=1'); // reset from page 3
    vi.useRealTimers();
  });

  it('setFilter sends the param and resets page', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => paginatedPayload(1, 20, 45) });
    const { result } = renderHook(() => usePaginatedList<{ id: number }>({ endpoint: '/api/x' }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    fetchMock.mockClear();

    act(() => {
      result.current.setPage(2);
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fetchMock.mockClear();

    act(() => {
      result.current.setFilter('isActive', 'true');
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const lastUrl = fetchMock.mock.calls.at(-1)![0] as string;
    expect(lastUrl).toContain('isActive=true');
    expect(lastUrl).toContain('page=1');
  });

  it('surfaces server error messages', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'boom' }),
    });
    const { result } = renderHook(() => usePaginatedList<{ id: number }>({ endpoint: '/api/x' }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('boom');
    expect(result.current.rows).toHaveLength(0);
  });

  it('maps pagination state onto PaginationControls props', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => paginatedPayload(2, 10, 30) });
    const { result } = renderHook(() => usePaginatedList<{ id: number }>({ endpoint: '/api/x', pageSize: 10 }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.paginationControlsProps.metadata).toEqual({
      totalCount: 30,
      totalPages: 3,
      currentPage: 2,
      hasNextPage: true,
      hasPrevPage: true,
    });
    expect(result.current.paginationControlsProps.currentLimit).toBe(10);
  });
});
