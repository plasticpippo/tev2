import React from 'react';
import { render, act, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { LayoutProvider, useLayout } from '../contexts/LayoutContext';
import type { LayoutContextValue } from '../contexts/LayoutContext';
import { getTillLayout } from '../../services/layoutService';

vi.mock('../../contexts/ToastContext', () => {
  const addToast = vi.fn();
  return { useToast: () => ({ addToast }) };
});

// Stable identities: new fn-per-call here would recreate the context callbacks
// (and their effect deps) on every render.
const t = (k: string) => k;
vi.mock('react-i18next', () => ({
  // src/i18n/index.ts (pulled in via utils/formatting) calls .use(initReactI18next)
  // at module load — stub it as well as useTranslation.
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t }),
}));

vi.mock('../../services/layoutService', () => ({
  getTillLayout: vi.fn(),
  saveTillLayout: vi.fn(),
  resetTillLayout: vi.fn(),
  getSharedLayouts: vi.fn(),
  createSharedLayout: vi.fn(),
  loadSharedLayoutToTill: vi.fn(),
}));

const mockGetTillLayout = vi.mocked(getTillLayout);

// Captures the latest context value on every render.
let latest: LayoutContextValue | undefined;
const Probe: React.FC = () => {
  latest = useLayout();
  return null;
};

const row = (id: number, categoryId: number, variantId: number, gridColumn: number, gridRow: number) => ({
  id, tillId: 21, categoryId, variantId, gridColumn, gridRow,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z'
});

// Favourites (-1, the boot tab) has a placed tile so the loaded layout really
// differs from the empty default baseline — exactly the boot scenario that
// used to latch isDirty=true.
const layoutsByCategory: Record<number, Awaited<ReturnType<typeof getTillLayout>>> = {
  [-1]: [row(50, -1, 99, 1, 1)],
  12: [row(55, 12, 29, 1, 1), row(56, 12, 30, 2, 1)],
  // Category 13 clashes with 12: variant 31 sits on cell (1,1) (occupied by
  // 29) and variant 29 is placed a second time — both must be dropped by the
  // first-wins union.
  13: [row(57, 13, 31, 1, 1), row(58, 13, 29, 1, 2)],
};

describe('LayoutContext', () => {
  beforeEach(() => {
    mockGetTillLayout.mockImplementation((_tillId, categoryId) =>
      Promise.resolve(layoutsByCategory[categoryId] ?? [])
    );
  });

  it('K1: isDirty stays false after the initial layout load, true only after a real edit', async () => {
    render(
      <LayoutProvider tillId={21}>
        <Probe />
      </LayoutProvider>
    );

    // Boot fetch lands (non-empty favourites layout differs from baseline).
    await waitFor(() => expect(latest?.isLoading).toBe(false));
    expect(latest?.isDirty).toBe(false);

    // Real user edit → dirty.
    act(() => {
      latest?.updateButtonPosition(99, 3, 3);
    });
    expect(latest?.isDirty).toBe(true);
  });

  it('K1: a genuinely dirty layout still guards category switches with confirm', async () => {
    render(
      <LayoutProvider tillId={21}>
        <Probe />
      </LayoutProvider>
    );
    await waitFor(() => expect(latest?.isLoading).toBe(false));

    act(() => {
      latest?.updateButtonPosition(99, 3, 3);
    });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    act(() => {
      latest?.setCurrentCategory(12);
    });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(latest?.currentCategoryId).toBe('favourites');
    confirmSpy.mockRestore();
  });

  it('K2: All tab batch-fetches every category once and exposes the first-wins union', async () => {
    render(
      <LayoutProvider tillId={21}>
        <Probe />
      </LayoutProvider>
    );
    await waitFor(() => expect(latest?.isLoading).toBe(false));

    act(() => {
      latest?.setCurrentCategory('all');
    });
    expect(latest?.currentCategoryId).toBe('all');

    await act(async () => {
      await latest?.ensureCategoryLayouts([12, 13]);
    });
    await waitFor(() => expect(latest?.isLoading).toBe(false));

    // Each category fetched exactly once — no fetch loop.
    const fetched = mockGetTillLayout.mock.calls.map(c => c[1]);
    expect(fetched.filter(id => id === 12)).toHaveLength(1);
    expect(fetched.filter(id => id === 13)).toHaveLength(1);

    // Union across categories: variant 29 (first occurrence, cell 1,1) and
    // variant 30 win; the duplicate 29 placement and the clashing cell of
    // variant 31 are dropped.
    const union = latest?.getCurrentCategoryLayout();
    expect(union?.positions.map(p => p.variantId)).toEqual([29, 30]);
  });
});
