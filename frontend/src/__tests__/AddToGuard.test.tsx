import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  TabManagementProvider,
  useTabManagementContext,
} from '../../contexts/TabManagementContext';
import { TableCheckProvider, useTableCheckContext } from '../../contexts/TableCheckContext';
import type { OrderItem, Tab, TableCheck } from '@shared/types';

// Guards against the Add-to-Tab / Add-to-Check double-merge race: a second
// click while the first add is still in flight must be a no-op (the merge runs
// once), and the guard must clear after settle so subsequent adds work —
// including after a failure.

const mocks = vi.hoisted(() => ({
  saveTab: vi.fn(),
  appendTabItems: vi.fn(),
  saveTableCheck: vi.fn(),
  appendTableCheckItems: vi.fn(),
  updateOrderSessionStatus: vi.fn(),
  deleteTab: vi.fn(),
}));

vi.mock('../../services/apiService', () => mocks);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const clearOrder = vi.fn();
const setActiveTableCheck = vi.fn();
const setActiveTab = vi.fn();

// Mutable so the D5 active-tab guard test can simulate a loaded tab.
const orderState = vi.hoisted(() => ({ activeTab: null as Tab | null }));

const orderItems: OrderItem[] = [
  {
    id: 'oi1',
    variantId: 10,
    productId: 1,
    name: 'Beer',
    price: 4,
    quantity: 2,
    effectiveTaxRate: 10,
    taxRateId: null,
    taxRateName: 'VAT',
    taxRatePercent: 10,
  },
];

const tab: Tab = {
  id: 1,
  name: 'Tab 1',
  items: [],
  createdAt: '2026-01-01T00:00:00Z',
  tillId: 1,
  tillName: 'Main',
  version: 0,
};

const check: TableCheck = {
  id: 'check1',
  name: 'Table 1',
  items: [],
  status: 'open',
  tableId: 'table1',
  tillId: 1,
  tillName: 'Main',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  version: 0,
};

vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({
    currentUser: { id: '11111111-1111-4111-8111-111111111111', username: 'tester', name: 'Tester' },
    assignedTillId: 1,
  }),
}));

vi.mock('../../contexts/OrderContext', () => ({
  useOrderContext: () => ({
    orderItems,
    setOrderItems: vi.fn(),
    clearOrder,
    activeTab: orderState.activeTab,
    setActiveTab,
    activeTableCheck: null,
    setActiveTableCheck,
  }),
}));

vi.mock('../../contexts/GlobalDataContext', () => ({
  useGlobalDataContext: () => ({
    appData: { tabs: [tab], tableChecks: [check] },
    currentTillName: 'Main',
  }),
}));

function renderTabProbe() {
  let ctx: ReturnType<typeof useTabManagementContext> | undefined;
  const Probe = () => {
    ctx = useTabManagementContext();
    return null;
  };
  render(
    <TabManagementProvider>
      <Probe />
    </TabManagementProvider>
  );
  return () => ctx!;
}

function renderCheckProbe() {
  let ctx: ReturnType<typeof useTableCheckContext> | undefined;
  const Probe = () => {
    ctx = useTableCheckContext();
    return null;
  };
  render(
    <TableCheckProvider>
      <Probe />
    </TableCheckProvider>
  );
  return () => ctx!;
}

/** A promise whose settlement is controlled by the test. */
function pending<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

function flush() {
  // Let all queued microtasks (awaits, finally blocks) run.
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Add-to-Tab in-flight guard (TabManagementContext)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    orderState.activeTab = null;
    mocks.updateOrderSessionStatus.mockResolvedValue(true);
  });

  it('no-ops when the target tab is the loaded (active) tab (D5)', async () => {
    // The loaded cart IS the tab: appending it back would double the order.
    orderState.activeTab = tab;
    const getCtx = renderTabProbe();

    await getCtx().handleAddToTab(1);

    expect(mocks.appendTabItems).not.toHaveBeenCalled();
    expect(clearOrder).not.toHaveBeenCalled();
  });

  it('still appends when the target tab is a different one', async () => {
    orderState.activeTab = { ...tab, id: 99 };
    mocks.appendTabItems.mockResolvedValue({ ...tab, version: 1 });
    const getCtx = renderTabProbe();

    await getCtx().handleAddToTab(1);

    expect(mocks.appendTabItems).toHaveBeenCalledTimes(1);
  });

  it('ignores a second click while the first add is in flight', async () => {
    const { promise, settle } = pending<Tab>({ ...tab, version: 1 });
    mocks.appendTabItems.mockReturnValue(promise);

    const getCtx = renderTabProbe();
    const first = getCtx().handleAddToTab(1);
    const second = getCtx().handleAddToTab(1); // double click, first still pending

    expect(mocks.appendTabItems).toHaveBeenCalledTimes(1);

    settle({ ...tab, version: 1 });
    await Promise.all([first, second]);
    await waitFor(() => expect(clearOrder).toHaveBeenCalledTimes(1));
  });

  it('clears the guard after success so a later add goes through', async () => {
    mocks.appendTabItems.mockResolvedValue({ ...tab, version: 1 });
    const getCtx = renderTabProbe();

    await getCtx().handleAddToTab(1);
    await getCtx().handleAddToTab(1);

    expect(mocks.appendTabItems).toHaveBeenCalledTimes(2);
  });

  it('clears the guard after failure so the add can be retried', async () => {
    mocks.appendTabItems.mockRejectedValueOnce(new Error('boom'));
    mocks.appendTabItems.mockResolvedValue({ ...tab, version: 1 });
    const getCtx = renderTabProbe();

    await getCtx().handleAddToTab(1); // fails, error swallowed by handler
    await flush();
    await getCtx().handleAddToTab(1); // must not be blocked by the guard

    expect(mocks.appendTabItems).toHaveBeenCalledTimes(2);
  });

  it('voiding the loaded tab clears the cart (F2)', async () => {
    orderState.activeTab = tab;
    mocks.deleteTab.mockResolvedValue(undefined);
    const getCtx = renderTabProbe();

    await getCtx().handleCloseTab(1);

    expect(mocks.deleteTab).toHaveBeenCalledWith(1);
    expect(clearOrder).toHaveBeenCalledWith(false);
  });

  it('voiding a different tab leaves the loaded cart alone (F2)', async () => {
    orderState.activeTab = { ...tab, id: 99 };
    mocks.deleteTab.mockResolvedValue(undefined);
    const getCtx = renderTabProbe();

    await getCtx().handleCloseTab(1);

    expect(mocks.deleteTab).toHaveBeenCalledWith(1);
    expect(clearOrder).not.toHaveBeenCalled();
  });
});

describe('Add-to-Check in-flight guard (TableCheckContext)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateOrderSessionStatus.mockResolvedValue(true);
  });

  it('ignores a second click while the first add is in flight', async () => {
    const { promise, settle } = pending<TableCheck>({ ...check, version: 1 });
    mocks.appendTableCheckItems.mockReturnValue(promise);

    const getCtx = renderCheckProbe();
    const first = getCtx().handleAddToCheck('check1');
    const second = getCtx().handleAddToCheck('check1');

    expect(mocks.appendTableCheckItems).toHaveBeenCalledTimes(1);

    settle({ ...check, version: 1 });
    await Promise.all([first, second]);
    await waitFor(() => expect(clearOrder).toHaveBeenCalledTimes(1));
  });

  it('clears the guard after success so a later add goes through', async () => {
    mocks.appendTableCheckItems.mockResolvedValue({ ...check, version: 1 });
    const getCtx = renderCheckProbe();

    await getCtx().handleAddToCheck('check1');
    await getCtx().handleAddToCheck('check1');

    expect(mocks.appendTableCheckItems).toHaveBeenCalledTimes(2);
  });

  it('clears the guard after failure so the add can be retried', async () => {
    mocks.appendTableCheckItems.mockRejectedValueOnce(new Error('boom'));
    mocks.appendTableCheckItems.mockResolvedValue({ ...check, version: 1 });
    const getCtx = renderCheckProbe();

    await getCtx().handleAddToCheck('check1');
    await flush();
    await getCtx().handleAddToCheck('check1');

    expect(mocks.appendTableCheckItems).toHaveBeenCalledTimes(2);
  });
});
