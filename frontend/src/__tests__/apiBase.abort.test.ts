import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeApiRequest } from '../../services/apiBase';

const fetchMock = vi.fn();

describe('makeApiRequest abort handling', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('rethrows the original AbortError when the caller cancels (not the timeout message)', async () => {
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })
    );

    const promise = makeApiRequest('/api/test', { signal: controller.signal });
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    await expect(promise).rejects.not.toThrow(/timed out/i);
  });

  it('throws the timeout error when the request times out', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })
    );

    const promise = makeApiRequest('/api/test');
    const assertion = expect(promise).rejects.toThrow(/api\.requestTimeout|timed out/i);
    vi.advanceTimersByTime(10_000);
    await assertion;
  });
});
