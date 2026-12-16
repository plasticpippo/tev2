import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getTenantInfo } from '../../services/userService';

// Single-tenant install served from a raw IP (http://192.168.1.70): the probe
// must NOT be skipped — /api/tenant-info answers there (handler falls back to
// req.tenantId) and the login screen needs staffLoginMode from it.
const setLocation = (hostname: string) => {
  Object.defineProperty(window, 'location', {
    value: { ...window.location, hostname },
    writable: true,
  });
};

describe('getTenantInfo', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    setLocation('192.168.1.70');
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    setLocation('localhost');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fetches on a raw-IP host and returns the staff login mode', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ staffLoginMode: 'PIN', cloudMode: false }) });
    const info = await getTenantInfo();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/tenant-info');
    expect(info).toEqual({ staffLoginMode: 'PIN', cloudMode: false });
  });

  it('reports unbound on a non-ok response', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'Unknown tenant' }) });
    await expect(getTenantInfo()).resolves.toEqual({});
  });

  it('reports unbound when the fetch itself fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(getTenantInfo()).resolves.toEqual({});
  });
});
