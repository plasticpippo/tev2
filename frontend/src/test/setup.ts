import '@testing-library/jest-dom';
import { vi } from 'vitest';

// jsdom 22 + vitest 4: localStorage/sessionStorage are not exposed on the
// Node global, and tests + app code (persistState) read them at import time.
if (typeof globalThis.localStorage === 'undefined') {
  const mem = () => {
    let s: Record<string, string> = {};
    return {
      getItem: (k: string) => (k in s ? s[k] : null),
      setItem: (k: string, v: string) => { s[k] = String(v); },
      removeItem: (k: string) => { delete s[k]; },
      clear: () => { s = {}; },
      key: (i: number) => Object.keys(s)[i] ?? null,
      get length() { return Object.keys(s).length; },
    };
  };
  (globalThis as any).localStorage = mem();
  (globalThis as any).sessionStorage = mem();
}

// Properly mock the fetch API
global.fetch = vi.fn(() =>
  Promise.resolve({
    ok: true,
    json: () => Promise.resolve({}),
    status: 200
  } as Response)
);

// Provide a global jest mock function alias for compatibility.
// The timer functions matter for @testing-library's asyncWrapper: when fake
// timers are enabled it calls jest.advanceTimersByTime(0) to drain the queue.
global.jest = {
  fn: vi.fn,
  spyOn: vi.spyOn,
  clearAllMocks: vi.clearAllMocks,
  resetAllMocks: vi.resetAllMocks,
  restoreAllMocks: vi.restoreAllMocks,
  advanceTimersByTime: vi.advanceTimersByTime,
  advanceTimersToNextTimer: vi.advanceTimersToNextTimer,
  runAllTimers: vi.runAllTimers,
  runOnlyPendingTimers: vi.runOnlyPendingTimers,
  useFakeTimers: vi.useFakeTimers,
  useRealTimers: vi.useRealTimers,
} as any;