import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renameTab } from '../../services/transactionService';
import { subscribeToUpdates } from '../../services/apiBase';

// Bug 009 contract test: the backend PUT /api/tabs/:id handler requires
// `version` (optimistic lock), validates a non-empty name and treats a present
// `items` key as a FULL REPLACE — so a rename must send { name, version } only.
describe('renameTab', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 7, name: 'Serpenti', items: [], version: 4 }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('PUTs the new name with the optimistic-lock version and no items key', async () => {
    const tab = await renameTab(7, 'Serpenti', 3);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/tabs/7');
    expect(init.method).toBe('PUT');
    const body = JSON.parse(init.body);
    expect(body).toEqual({ name: 'Serpenti', version: 3 });
    expect(body).not.toHaveProperty('items');
    expect(tab).toEqual({ id: 7, name: 'Serpenti', items: [], version: 4 });
  });

  it('refreshes the tabs list through the existing notifyUpdates path', async () => {
    let refreshes = 0;
    const unsubscribe = subscribeToUpdates(() => { refreshes++; });

    await renameTab(7, 'Serpenti', 3);
    unsubscribe();

    expect(refreshes).toBe(1);
  });

  it('throws the server-localized error on a non-ok response (409 duplicate/conflict)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'Duplicate' }) });
    await expect(renameTab(7, 'Dup', 3)).rejects.toThrow('Duplicate');
  });
});
