import { describe, it, expect, vi, afterEach } from 'vitest';
import { rateLimitMessage } from '../../components/LoginScreen';
import { unlock } from '../../services/userService';

const t = (key: string, opts?: Record<string, unknown>) =>
  opts && 'minutes' in opts ? `${key}:${opts.minutes}` : key;

describe('rateLimitMessage', () => {
  it.each([
    [undefined, 'errors.tooManyAttempts'], // no header -> generic
    [0, 'errors.tooManyAttempts'], // non-positive -> generic
    [1, 'errors.tooManyAttemptsWait:1'],
    [59, 'errors.tooManyAttemptsWait:1'],
    [60, 'errors.tooManyAttemptsWait:1'],
    [61, 'errors.tooManyAttemptsWait:2'],
    [900, 'errors.tooManyAttemptsWait:15'],
  ])('retryAfter=%s -> %s', (retryAfter, expected) => {
    expect(rateLimitMessage(t, retryAfter as number | undefined)).toBe(expected);
  });
});

describe('userService 429 Retry-After', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const respond = (headers: Record<string, string>) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      headers: new Headers(headers),
      json: async () => ({ error: 'rate limited' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('attaches retryAfter from the Retry-After header', async () => {
    respond({ 'Retry-After': '120' });
    await expect(unlock('u', 'p')).rejects.toMatchObject({ status: 429, retryAfter: 120 });
  });

  it('omits retryAfter when the header is missing', async () => {
    respond({});
    const err = await unlock('u', 'p').catch((e) => e);
    expect(err).toMatchObject({ status: 429 });
    expect(err.retryAfter).toBeUndefined();
  });
});
