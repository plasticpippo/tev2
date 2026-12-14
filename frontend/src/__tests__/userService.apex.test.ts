import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isApexHost, getTenantInfo } from '../../services/userService';

// L1: on the bare cloud apex /api/tenant-info 404s by design (no tenant to
// resolve) — the fetch must be skipped so a fresh load logs no console error.
const setLocation = (hostname: string) => {
  Object.defineProperty(window, 'location', {
    value: { ...window.location, hostname },
    writable: true,
  });
};

describe('isApexHost', () => {
  it.each([
    ['assopos.cloud', true],
    ['www.assopos.cloud', true],
    ['app.assopos.cloud', true],
    ['API.assopos.cloud', true], // case-insensitive
    ['pippo.assopos.cloud', false], // tenant subdomain
    ['localhost', false],
    // IPv4 literals: no tenant can resolve from a bare IP — skip the probe.
    ['127.0.0.1', true],
    ['192.168.1.50', true],
    ['192.168.1.83', true], // raw-IP staging host from the sweep
    ['pos.example.com', false], // custom self-host domain: keep fetching
    ['tenant.example.com', false],
  ])('%s -> %s', (host, expected) => {
    expect(isApexHost(host)).toBe(expected);
  });
});

describe('getTenantInfo', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('skips the fetch on the apex and reports unbound', async () => {
    setLocation('assopos.cloud');
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ slug: 'x' }) });
    await expect(getTenantInfo()).resolves.toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips the fetch on a raw-IP host and reports unbound', async () => {
    setLocation('192.168.1.83');
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ slug: 'x' }) });
    await expect(getTenantInfo()).resolves.toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches on a tenant subdomain', async () => {
    setLocation('pippo.assopos.cloud');
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ slug: 'pippo', staffLoginMode: 'PIN' }) });
    const info = await getTenantInfo();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(info.slug).toBe('pippo');
  });
});
