import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { TablesTabsModal } from '../../components/TablesTabsModal';
import { formatCurrency } from '../../utils/formatting';
import { UIStateProvider } from '../../contexts/UIStateContext';
import type { Room, Table, TableCheck, Tab, OrderItem } from '../../../shared/types';

// The mocks below cut the import chain (services → apiBase → i18n) that
// normally initializes react-i18next, so initialize it explicitly.
import '../i18n';

const addToast = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast }),
}));

// Add-to-Tab / Close-Tab wiring: TablesTabsModal reads the shared handlers +
// the loaded tab from the contexts (stable identities, reset per test below).
const handleAddToTab = vi.fn();
const handleCloseTab = vi.fn();
const activeTabRef: { current: Tab | null } = { current: null };
vi.mock('../../contexts/TabManagementContext', () => ({
  useTabManagementContext: () => ({ handleAddToTab, handleCloseTab }),
}));
vi.mock('../../contexts/OrderContext', () => ({
  useOrderContext: () => ({ activeTab: activeTabRef.current }),
}));

// FloorPlanView's status sheet (long-press path) is out of scope here; the
// service it calls is mocked to keep the import chain cut.
vi.mock('../../services/tableService', () => ({
  updateTableStatus: vi.fn().mockResolvedValue({}),
}));

// EditItemsModal's name field uses VKeyboardInput (needs the virtual keyboard
// provider); replace with a plain input.
vi.mock('../../components/VKeyboardInput', () => ({
  VKeyboardInput: React.forwardRef<HTMLInputElement, Record<string, unknown>>(
    (props, _ref) => <input {...props} />
  ),
}));

const saveTableCheckMock = vi.fn();
const appendTableCheckItemsMock = vi.fn();
const appendTabItemsMock = vi.fn();
vi.mock('../../services/apiService', () => ({
  saveTableCheck: (...args: unknown[]) => saveTableCheckMock(...args),
  appendTableCheckItems: (...args: unknown[]) => appendTableCheckItemsMock(...args),
  appendTabItems: (...args: unknown[]) => appendTabItemsMock(...args),
}));

const room: Room = {
  id: 'room1',
  name: 'Main Dining',
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2023-01-01T00:00:00Z',
  tables: [],
};

let seq = 0;
const mkItem = (price: number): OrderItem => ({
  id: `item-${++seq}`,
  variantId: seq,
  productId: seq,
  name: `Item ${seq}`,
  price,
  quantity: 1,
  effectiveTaxRate: 0.1,
  taxRateName: 'VAT',
  taxRatePercent: 10,
});

const mkTable = (overrides: Partial<Table>): Table => ({
  id: 't1',
  name: 'Table 1',
  x: 50,
  y: 50,
  width: 100,
  height: 100,
  status: 'available',
  roomId: 'room1',
  version: 1,
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2023-01-01T00:00:00Z',
  room,
  checks: [],
  ...overrides,
});

const mkCheck = (overrides: Partial<TableCheck>): TableCheck => ({
  id: 'c1',
  name: 'Order 1',
  items: [],
  status: 'open',
  tableId: 't2',
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2023-01-01T00:00:00Z',
  version: 1,
  ...overrides,
});

const mkTab = (overrides: Partial<Tab>): Tab => ({
  id: 7,
  name: 'Tab 7',
  items: [],
  createdAt: '2026-01-01T00:00:00Z',
  tillId: 1,
  tillName: 'Till 1',
  version: 1,
  ...overrides,
});

const baseHandlers = () => ({
  onClose: vi.fn(),
  onCreateCheck: vi.fn().mockResolvedValue(undefined),
  onUpdateCheck: vi.fn().mockResolvedValue(null),
  onSaveCheck: vi.fn().mockResolvedValue(undefined),
  onCloseCheck: vi.fn().mockResolvedValue(undefined),
  onRequestBill: vi.fn().mockResolvedValue(undefined),
  onPayCheck: vi.fn().mockResolvedValue(undefined),
  onTransfer: vi.fn().mockResolvedValue(undefined),
  onCloseTab: vi.fn().mockResolvedValue(undefined),
  onUpdateTab: vi.fn().mockResolvedValue(null),
  onCartSent: vi.fn(),
  onCreateTab: vi.fn().mockResolvedValue(undefined),
  onLoadCheck: vi.fn().mockResolvedValue(true),
  // Load a bar tab: true on success (modal auto-closes), false on failure.
  onLoadTab: vi.fn().mockResolvedValue(true),
});

const renderModal = (
  props: {
    cartItems?: OrderItem[];
    tabs?: Tab[];
    tableChecks?: TableCheck[];
    tables?: Table[];
  } = {},
  handlers = baseHandlers()
) =>
  render(
    <UIStateProvider>
      <TablesTabsModal
        isOpen
        showTables
        showTabs
        tables={props.tables ?? [mkTable({}), mkTable({ id: 't2', name: 'Table 2', x: 200 })]}
        rooms={[room]}
        tableChecks={props.tableChecks ?? []}
        tabs={props.tabs ?? []}
        activeTableCheck={null}
        currentUserRole="Admin"
        assignedTillId={1}
        currentTillName="Main Bar"
        cartItems={props.cartItems ?? []}
        {...handlers}
      />
    </UIStateProvider>
  );

describe('TablesTabsModal', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
    addToast.mockClear();
    handleAddToTab.mockClear();
    handleCloseTab.mockClear();
    activeTabRef.current = null;
    saveTableCheckMock.mockReset();
    appendTableCheckItemsMock.mockReset();
    appendTabItemsMock.mockReset();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('renders both pane tabs and shows the floor plan with room selector', async () => {
    renderModal();

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Tables' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tabs' })).toBeInTheDocument();
    // Tables pane active: the floor plan's own room selector is visible, the
    // internal Bar pseudo-room tab is hidden (the modal's Tabs pane replaces it).
    expect(await screen.findByRole('button', { name: 'Main Dining' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Bar ·/ })).not.toBeInTheDocument();

    // Switching to the Tabs pane shows BarTabsView.
    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));
    expect(await screen.findByRole('button', { name: /Open New Tab/ })).toBeInTheDocument();
  });

  it('two-tap confirm: first tap arms the tile (no append), second tap on the same table sends', async () => {
    const h = baseHandlers();
    const cart = [mkItem(8), mkItem(2)]; // €10.00
    const existing = mkCheck({ tableId: 't2', items: [mkItem(12.5)] });
    saveTableCheckMock.mockResolvedValue(existing);
    appendTableCheckItemsMock.mockResolvedValue(
      mkCheck({ tableId: 't2', items: [...existing.items, ...cart] })
    );
    renderModal({ cartItems: cart, tableChecks: [existing] }, h);

    // Tables pane is active; the FIRST tap only arms the tile: no append
    // path, the armed chip carries the data-armed marker.
    const tile = await screen.findByTitle(/Table 2/);
    fireEvent.click(tile);
    expect(tile).toHaveAttribute('data-armed', 'true');
    await waitFor(() => expect(appendTableCheckItemsMock).not.toHaveBeenCalled());

    // The SECOND tap of the same tile sends. The existing check must NOT go
    // through saveTableCheck (a PUT replaces items) — the cart appends to it.
    fireEvent.click(tile);
    await waitFor(() => {
      expect(saveTableCheckMock).not.toHaveBeenCalled();
      expect(appendTableCheckItemsMock).toHaveBeenCalledWith(existing.id, cart);
    });
    // Cart cleared, success toast fires, modal closes on success (F1).
    await waitFor(() => expect(h.onCartSent).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(h.onClose).toHaveBeenCalled());
    expect(addToast).toHaveBeenCalledWith(
      expect.stringContaining(formatCurrency(22.5)),
      'success',
      4000
    );
  });

  it('auto-send create stamps the session till (bug 014: till-less checks record tillId 0)', async () => {
    const h = baseHandlers();
    const cart = [mkItem(4)];
    saveTableCheckMock.mockResolvedValue(mkCheck({ tableId: 't1', items: cart }));
    appendTableCheckItemsMock.mockResolvedValue(mkCheck({ tableId: 't1', items: cart }));
    renderModal({ cartItems: cart }, h);

    // Table 1 has no open check → the send goes through the CREATE path.
    const tile = await screen.findByTitle(/Table 1/);
    fireEvent.click(tile); // arm
    fireEvent.click(tile); // send
    await waitFor(() =>
      expect(saveTableCheckMock).toHaveBeenCalledWith(
        expect.objectContaining({ tableId: 't1', items: [], status: 'open', tillId: 1, tillName: 'Main Bar' })
      )
    );
    await waitFor(() => expect(h.onCartSent).toHaveBeenCalled());
  });

  it('first tap on table A then a tap on table B re-arms B and appends nothing', async () => {
    const h = baseHandlers();
    renderModal({ cartItems: [mkItem(8)] }, h);

    const tableA = await screen.findByTitle(/Table 1/);
    const tableB = await screen.findByTitle(/Table 2/);
    fireEvent.click(tableA);
    expect(tableA).toHaveAttribute('data-armed', 'true');

    fireEvent.click(tableB);
    expect(tableB).toHaveAttribute('data-armed', 'true');
    expect(tableA).not.toHaveAttribute('data-armed');
    // Re-arming never sends: no append, no cart clear, no close.
    await waitFor(() => expect(appendTableCheckItemsMock).not.toHaveBeenCalled());
    expect(h.onCartSent).not.toHaveBeenCalled();
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it('opens the table detail panel when the cart is empty', async () => {
    const h = baseHandlers();
    renderModal({}, h);

    fireEvent.click(await screen.findByTitle(/Table 1/));

    // Detail panel's hero action for a free table.
    expect(await screen.findByRole('button', { name: 'Start Order' })).toBeInTheDocument();
  });

  it('create-tab with a non-empty cart creates the tab and seeds it with the cart', async () => {
    const h = baseHandlers();
    const cart = [mkItem(5)];
    appendTabItemsMock.mockResolvedValue(mkTab({}));
    renderModal({ cartItems: cart, tabs: [] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));
    fireEvent.click(await screen.findByRole('button', { name: /Open New Tab/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); // blank name

    await waitFor(() => {
      // The modal passes the cart as the second arg of onCreateTab
      // (BarTabsView hands through '' for a blank name).
      expect(h.onCreateTab).toHaveBeenCalledWith('', cart);
    });
  });

  it('send failure (second tap) toasts and keeps the cart with the arm cleared', async () => {
    const h = baseHandlers();
    saveTableCheckMock.mockRejectedValue(new Error('network down'));
    renderModal({ cartItems: [mkItem(8)] }, h);

    const tile = await screen.findByTitle(/Table 1/);
    fireEvent.click(tile); // arm
    fireEvent.click(tile); // send

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('network down', 'error', 5000);
    });
    expect(h.onCartSent).not.toHaveBeenCalled();
    expect(h.onClose).not.toHaveBeenCalled();
    // The send attempt consumed the arm; the next tap re-arms first.
    expect(tile).not.toHaveAttribute('data-armed');
  });

  it('tab card age renders humanized (e.g. 5m), not raw minutes', async () => {
    const h = baseHandlers();
    const tab = mkTab({
      items: [mkItem(4)],
      createdAt: new Date(Date.now() - 5 * 60000).toISOString(),
    });
    renderModal({ tabs: [tab] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));

    // '· <elapsed>' on the card: the humanized unit string, not '{{count}} min'.
    const age = await screen.findByText(/·\s*\d+[mdh]/);
    expect(age.textContent).toMatch(/\d+[mdh]/);
    expect(age.textContent).not.toMatch(/\d+ min$/);
  });

  it('tab card Load loads the tab and closes the modal on success', async () => {
    const h = baseHandlers();
    const tab = mkTab({ items: [mkItem(4)] });
    renderModal({ tabs: [tab] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));

    // D1: exactly two buttons per card.
    fireEvent.click(await screen.findByRole('button', { name: 'Load' }));
    await waitFor(() => expect(h.onLoadTab).toHaveBeenCalledWith(7));
    await waitFor(() => expect(h.onClose).toHaveBeenCalled());
  });

  it('tab card Load keeps the modal open when loading fails', async () => {
    const h = baseHandlers();
    h.onLoadTab.mockResolvedValue(false); // e.g. empty tab / session save failure
    const tab = mkTab({ items: [mkItem(4)] });
    renderModal({ tabs: [tab] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Load' }));
    await waitFor(() => expect(h.onLoadTab).toHaveBeenCalledWith(7));
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it('tab card Add appends the cart to the tab (works on empty tabs) and keeps the modal open', async () => {
    const h = baseHandlers();
    const cart = [mkItem(8)];
    renderModal({ tabs: [mkTab({ items: [] })], cartItems: cart }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));

    const add = await screen.findByRole('button', { name: 'Add to tab' });
    // D4 untouched: the empty tab's Load stays greyed while Add is live.
    expect(screen.getByRole('button', { name: 'Load' })).toBeDisabled();
    fireEvent.click(add);
    await waitFor(() => expect(handleAddToTab).toHaveBeenCalledWith(7));
    // Adding is not a send/close: the card list updates in place.
    expect(h.onClose).not.toHaveBeenCalled();
    expect(h.onCartSent).not.toHaveBeenCalled();
  });

  it('tab card Add is disabled for the tab already loaded in the cart', async () => {
    const h = baseHandlers();
    activeTabRef.current = mkTab({});
    renderModal({ tabs: [mkTab({})], cartItems: [mkItem(8)] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));

    const add = await screen.findByRole('button', { name: 'Add to tab' });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', 'This tab is already loaded in the cart');
    fireEvent.click(add);
    expect(handleAddToTab).not.toHaveBeenCalled();
  });

  it('tab card Close voids an empty tab (stuck-tab cleanup) and keeps the modal open', async () => {
    const h = baseHandlers();
    renderModal({ tabs: [mkTab({ id: 7, items: [] })] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));

    // The modal header's × also carries the accessible name "Close" — the
    // card's Close is the match whose visible text IS the label.
    const cardClose = (await screen.findAllByRole('button', { name: 'Close' }))
      .find(b => b.textContent === 'Close');
    expect(cardClose).toBeDefined();
    // D4 untouched: the empty tab's Load stays greyed while Close offers the exit.
    expect(screen.getByRole('button', { name: 'Load' })).toBeDisabled();
    fireEvent.click(cardClose as HTMLElement);
    await waitFor(() => expect(handleCloseTab).toHaveBeenCalledWith(7));
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it('tab card Close is absent for a tab with items (pay or transfer instead)', async () => {
    const h = baseHandlers();
    renderModal({ tabs: [mkTab({ id: 7, items: [mkItem(5)] })] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));

    expect(await screen.findByRole('button', { name: 'Load' })).toBeEnabled();
    const cardCloses = screen.getAllByRole('button', { name: 'Close' })
      .filter(b => b.textContent === 'Close');
    expect(cardCloses).toHaveLength(0);
  });

  // ------------------- 002: ESC closes the modal (guarded) -------------------

  it('ESC closes the idle modal (bug 002)', async () => {
    const h = baseHandlers();
    renderModal({}, h);
    await screen.findByRole('dialog');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  it('ESC does not close while a table send is in flight (bug 002)', async () => {
    const h = baseHandlers();
    const cart = [mkItem(4)];
    saveTableCheckMock.mockResolvedValue(mkCheck({ tableId: 't1', items: cart }));
    let resolveAppend!: (check: TableCheck) => void;
    appendTableCheckItemsMock.mockImplementation(
      () => new Promise<TableCheck>((resolve) => { resolveAppend = resolve; })
    );
    renderModal({ cartItems: cart }, h);

    const tile = await screen.findByTitle(/Table 1/);
    fireEvent.click(tile); // arm
    fireEvent.click(tile); // send
    await waitFor(() => expect(appendTableCheckItemsMock).toHaveBeenCalled());

    // Append in flight: ESC is ignored.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(h.onClose).not.toHaveBeenCalled();

    // Guard released on completion; the send flow closes the modal itself.
    resolveAppend(mkCheck({ tableId: 't1', items: cart }));
    await waitFor(() => expect(h.onClose).toHaveBeenCalledTimes(1));
  });

  it('ESC does not close the parent while the nested Move dialog is open (bug 002)', async () => {
    const h = baseHandlers();
    renderModal({ tabs: [mkTab()] }, h);

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Transfer' }));

    // MoveItemsModal sits on top: ESC must not bubble-close the parent.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(h.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // ------------------- 006b: loaded-tab row highlight -------------------

  it('the tab loaded in the cart is the highlighted row in the Tabs pane (bug 006b)', async () => {
    renderModal({ tabs: [mkTab({ id: 7, items: [mkItem(5)] }), mkTab({ id: 9, name: 'Tab 9', items: [mkItem(3)] })] });
    activeTabRef.current = mkTab({ id: 9, name: 'Tab 9', items: [mkItem(3)] });

    fireEvent.click(screen.getByRole('button', { name: 'Tabs' }));
    await screen.findByText('Tab 9');

    const highlighted = screen.getAllByText(/Tab [79]/).map(el => el.closest('.ring-amber-400'));
    // Exactly one highlighted row, and it is the loaded tab's.
    const rows = highlighted.filter(Boolean);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Tab 9');
    expect(rows[0]).not.toHaveTextContent('Tab 7');
  });
});
