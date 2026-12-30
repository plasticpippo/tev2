import React from 'react';
import { render, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OrderProvider, useOrderContext } from '../../contexts/OrderContext';
import type { OrderItem, TableCheck, Tab } from '@shared/types';

// Order-session lifecycle: items sent to a table check or paid out must never
// survive in the server-side order-session, or a rebooted terminal restores
// them into 'Current Order' and the next table tap auto-sends them into the
// open check again (duplicate billing: 10 items → 20, €110 → €220).

// Fake server-side session: the save mock IS the persistence, so a "fresh
// boot" re-reads exactly what the app last wrote.
const server = vi.hoisted(() => ({ items: null as OrderItem[] | null }));

const apiMocks = vi.hoisted(() => ({
  getOrderSession: vi.fn(),
  saveOrderSession: vi.fn(),
  saveOrderActivityLog: vi.fn(),
}));

vi.mock('../../services/apiService', () => apiMocks);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  // OrderContext → utils/offline → offlinePump → apiBase pulls the REAL
  // i18n bootstrap into this graph; it calls .use(initReactI18next).
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const sessionMocks = vi.hoisted(() => ({
  // Stable identity: a fresh object per render would re-trigger the
  // [currentUser] session-restore effect on every render (the real
  // SessionContext memoizes its value).
  currentUser: { id: '11111111-1111-4111-8111-111111111111', username: 'tester', name: 'Tester' },
}));

vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({ currentUser: sessionMocks.currentUser }),
}));

const globalData = vi.hoisted(() => ({
  appData: {
    tableChecks: [] as TableCheck[],
    tabs: [] as Tab[],
    settings: null,
  },
  isLoading: false,
}));

vi.mock('../../contexts/GlobalDataContext', () => ({
  useGlobalDataContext: () => ({
    appData: globalData.appData,
    isLoading: globalData.isLoading,
    maxMakableByVariantId: new Map<number, number>(),
  }),
}));

vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

let seq = 0;
const mkItem = (variantId: number, name: string, price: number, quantity = 1): OrderItem => ({
  id: `cli-${++seq}`,
  variantId,
  productId: variantId,
  name,
  price,
  quantity,
  effectiveTaxRate: 0.1,
  taxRateId: null,
  taxRateName: 'VAT',
  taxRatePercent: 10,
});

const mkCheck = (items: OrderItem[]): TableCheck => ({
  id: 'c1',
  name: 'Table 1',
  items,
  status: 'open',
  tableId: 't1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  version: 1,
});

// Probe exposing the live context value.
let ctx: ReturnType<typeof useOrderContext> | undefined;
const Probe = () => {
  ctx = useOrderContext();
  return null;
};

const renderProvider = () => render(<OrderProvider><Probe /></OrderProvider>);

// Flush only microtasks (0ms timer) — anything still behind the 500ms
// autosave debounce must NOT have fired yet when these tests assert.
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

beforeEach(() => {
  ctx = undefined;
  server.items = null;
  globalData.appData.tableChecks = [];
  globalData.appData.tabs = [];
  globalData.isLoading = false;
  apiMocks.getOrderSession.mockReset();
  apiMocks.saveOrderSession.mockReset();
  apiMocks.saveOrderActivityLog.mockReset();
  apiMocks.getOrderSession.mockImplementation(async () => ({ id: 1, items: server.items ?? [] }));
  apiMocks.saveOrderSession.mockImplementation(async (items: OrderItem[]) => {
    server.items = items;
    return { id: 1, items };
  });
  apiMocks.saveOrderActivityLog.mockImplementation(async () => ({}));
});

describe('order-session lifecycle (sent/paid carts cannot be resurrected)', () => {
  it('clearing the cart after a send wipes the server session immediately — a reboot restores an empty cart', async () => {
    const cart = [mkItem(1, 'Beer', 5), mkItem(2, 'Wine', 3, 2)];
    server.items = cart;
    const { unmount } = renderProvider();
    await waitFor(() => expect(ctx!.orderItems).toHaveLength(2));

    // onCartSent → clearOrder(false): the session must be cleared now, not
    // behind the 500ms debounce a reboot would kill.
    act(() => { ctx!.clearOrder(false); });
    await flush();

    expect(apiMocks.saveOrderSession).toHaveBeenCalledWith([]);
    expect(server.items).toEqual([]);

    // Fresh boot: re-read the session — no resurrected items.
    unmount();
    renderProvider();
    await flush();
    expect(ctx!.orderItems).toEqual([]);
  });

  it('paying out the editing cart clears cart + session: a fresh boot yields no phantom lines for a new tab', async () => {
    // Boot empty, then "load the check for payment" (cart = check lines,
    // autosaved to the session exactly like handleLoadCheck does).
    server.items = [];
    const { unmount } = renderProvider();
    // Let boot finish: isInitialLoadRef only clears 50ms after the restore
    // (the initial-load guard skips saves before that), so wait past it
    // before mutating the cart like a real session would.
    await act(async () => { await new Promise(r => setTimeout(r, 120)); });
    const checkItems = [mkItem(5, 'Pasta', 12), mkItem(6, 'Wine', 6, 2)];
    act(() => { ctx!.setOrderItems(checkItems); });
    await waitFor(() => expect(apiMocks.saveOrderSession).toHaveBeenCalledWith(checkItems));

    // Payout done → clearOrder (PaymentContext path): session emptied
    // immediately, so a reload mid-flow cannot resurrect the paid lines.
    act(() => { ctx!.clearOrder(false); });
    await flush();
    expect(apiMocks.saveOrderSession).toHaveBeenCalledWith([]);
    expect(server.items).toEqual([]);

    // Fresh boot (what a newly created tab's Load/seed would see).
    unmount();
    renderProvider();
    await flush();
    expect(ctx!.orderItems).toEqual([]);
  });

  it('boot-restore drops a session that mirrors an open table check (reload-while-check-open) and clears it', async () => {
    // The check's lines as the server stores them (server-side line ids).
    const check = mkCheck([
      { id: 'srv-1', variantId: 1, productId: 1, name: 'Beer', price: 5, quantity: 2, effectiveTaxRate: 0.1, taxRateName: 'VAT', taxRatePercent: 10 },
      { id: 'srv-2', variantId: 2, productId: 2, name: 'Wine', price: 3, quantity: 1, effectiveTaxRate: 0.1, taxRateName: 'VAT', taxRatePercent: 10 },
    ]);
    globalData.appData.tableChecks = [check];
    // The session restored on boot: same content, client-side line ids —
    // the signature of a session saved while the check was loaded.
    server.items = [mkItem(1, 'Beer', 5, 2), mkItem(2, 'Wine', 3)];

    renderProvider();
    await flush();

    // NOT restored as a free cart; the mirrored session is wiped too.
    expect(ctx!.orderItems).toEqual([]);
    expect(apiMocks.saveOrderSession).toHaveBeenCalledWith([]);
    expect(server.items).toEqual([]);
  });

  it('boot-restore drops a session that mirrors an open bar tab as well', async () => {
    const tab: Tab = {
      id: 7,
      name: 'Tab 7',
      items: [{ id: 'srv-9', variantId: 3, productId: 3, name: 'Spritz', price: 6, quantity: 3, effectiveTaxRate: 0.1, taxRateName: 'VAT', taxRatePercent: 10 }],
      createdAt: '2026-01-01T00:00:00Z',
      tillId: 1,
      tillName: 'Till 1',
      version: 1,
    };
    globalData.appData.tabs = [tab];
    server.items = [mkItem(3, 'Spritz', 6, 3)];

    renderProvider();
    await flush();

    expect(ctx!.orderItems).toEqual([]);
    expect(apiMocks.saveOrderSession).toHaveBeenCalledWith([]);
  });

  it('a session that matches no open order still restores (autosave/restore regression guard)', async () => {
    globalData.appData.tableChecks = [mkCheck([mkItem(1, 'Beer', 5, 2)])];
    server.items = [mkItem(9, 'Coffee', 1.5)];

    renderProvider();
    await flush();

    expect(ctx!.orderItems).toHaveLength(1);
    expect(ctx!.orderItems[0].name).toBe('Coffee');
  });
});
