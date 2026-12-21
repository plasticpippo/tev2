import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { FloorPlanView } from '../../components/floorplan/FloorPlanView';
import { formatCurrency } from '../../utils/formatting';
import { UIStateProvider } from '../../contexts/UIStateContext';
import type { Room, Table, TableCheck, Tab, OrderItem } from '../../../shared/types';

// The mocks below cut the import chain (services → apiBase → i18n) that
// normally initializes react-i18next, so initialize it explicitly.
import '../i18n';

// FloorPlanView toasts errors and updates statuses through these modules.
vi.mock('../../contexts/ToastContext', () => {
  const addToast = vi.fn();
  return { useToast: () => ({ addToast }) };
});

const updateTableStatusMock = vi.fn(() => Promise.resolve({}));
vi.mock('../../services/tableService', () => ({
  updateTableStatus: (...args: unknown[]) => updateTableStatusMock(...args),
}));

// The edit-items modal's name field uses VKeyboardInput, which requires the
// virtual keyboard provider; replace it with a plain input for tests.
vi.mock('../../components/VKeyboardInput', () => ({
  VKeyboardInput: React.forwardRef<HTMLInputElement, Record<string, unknown>>(
    ({ 'k-type': _kType, ...props }, _ref) => <input {...props} />
  ),
}));

// jsdom has no PointerEvent constructor and testing-library's pointer helpers
// drop the coordinates, so dispatch hand-built events with props assigned.
function firePointer(
  el: Element,
  type: 'pointerdown' | 'pointerup' | 'pointerleave' | 'pointercancel',
  init: { pointerId?: number; clientX?: number; clientY?: number } = {}
) {
  fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), init));
}

const room: Room = {
  id: 'room1',
  name: 'Main Dining',
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2023-01-01T00:00:00Z',
  tables: [],
};

let seq = 0;
const mkItem = (price: number, quantity: number): OrderItem => ({
  id: `item-${++seq}`,
  variantId: seq,
  productId: seq,
  name: `Item ${seq}`,
  price,
  quantity,
  effectiveTaxRate: 10,
  taxRateName: 'VAT',
  taxRatePercent: '10',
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
  name: 'Check 1',
  items: [],
  status: 'open',
  tableId: 't2',
  createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  updatedAt: '2023-01-01T00:00:00Z',
  version: 1,
  ...overrides,
});

const mkTab = (overrides: Partial<Tab>): Tab => ({
  id: 7,
  name: 'Tab 7',
  items: [],
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  tillId: 1,
  tillName: 'Till 1',
  version: 1,
  ...overrides,
});

const handlers = () => ({
  onCreateCheck: vi.fn().mockResolvedValue(undefined),
  onUpdateCheck: vi.fn().mockResolvedValue(mkCheck({})),
  onSaveCheck: vi.fn().mockResolvedValue(undefined),
  onAddToCheck: vi.fn().mockResolvedValue(undefined),
  onCloseCheck: vi.fn().mockResolvedValue(undefined),
  onRequestBill: vi.fn().mockResolvedValue(undefined),
  onPayCheck: vi.fn().mockResolvedValue(undefined),
  onTransfer: vi.fn().mockResolvedValue(undefined),
  onCreateTab: vi.fn().mockResolvedValue(undefined),
  onLoadTab: vi.fn().mockResolvedValue(true),
  onAddToTab: vi.fn().mockResolvedValue(undefined),
  onCloseTab: vi.fn().mockResolvedValue(undefined),
  onUpdateTab: vi.fn().mockResolvedValue(mkTab({})),
});

type Handlers = ReturnType<typeof handlers>;

const renderFloorPlan = (
  props: Partial<Parameters<typeof FloorPlanView>[0]> & { checks?: TableCheck[]; tabs?: Tab[]; tables?: Table[] },
  h: Handlers = handlers()
) => {
  const utils = render(
    <UIStateProvider>
      <FloorPlanView
        tables={props.tables ?? [mkTable({}), mkTable({ id: 't2', name: 'Table 2', status: 'occupied', x: 200 })]}
        rooms={[room]}
        tableChecks={props.checks ?? []}
        tabs={props.tabs ?? []}
        activeTableCheck={null}
        currentUserRole="Admin"
        {...h}
        {...props}
      />
    </UIStateProvider>
  );
  return { ...utils, handlers: h };
};

describe('FloorPlanView', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
    updateTableStatusMock.mockClear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('renders room tabs and glanceable chips with money and seated time', async () => {
    const check = mkCheck({ items: [mkItem(5, 2), mkItem(2.5, 1)] }); // €12.50 -> €13
    renderFloorPlan({ checks: [check] });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Main Dining' })).toBeInTheDocument();
    });

    const chip = screen.getByTitle(/Table 2/);
    expect(chip).toHaveTextContent('€13');
    expect(chip).toHaveTextContent('10m'); // seated 10 minutes (formatSeatedFor)
    expect(chip).toHaveClass('bg-red-500'); // occupied from the shared palette
  });

  it('pulses a chip whose check requested the bill', async () => {
    const check = mkCheck({ status: 'bill_requested', items: [mkItem(3, 1)] });
    renderFloorPlan({ checks: [check] });

    await waitFor(() => {
      expect(screen.getByTitle(/Table 2/)).toHaveClass('animate-pulse');
    });
  });

  it('renders the room background image layer when backgroundImage is set', async () => {
    const roomWithImage = { ...room, backgroundImage: '/uploads/room-backgrounds/main.png' };
    renderFloorPlan({ rooms: [roomWithImage] });

    await waitFor(() => {
      expect(screen.getByTitle(/Table 1/)).toBeInTheDocument();
    });

    const img = screen.getByAltText('');
    expect(img).toHaveAttribute('src', '/uploads/room-backgrounds/main.png');
    expect(img).toHaveAttribute('draggable', 'false');
  });

  it('grows sub-touch tiles to the 44px minimum; bigger tiles keep their stored size', async () => {
    // Bug 005b: jsdom measures the canvas at 0px -> fit scale 1, so plane px
    // == screen px here; a stored 40x30 tile previously rendered 40x30.
    renderFloorPlan({
      tables: [mkTable({ width: 40, height: 30 }), mkTable({ id: 't2', name: 'Table 2', x: 200 })],
    });

    const small = await screen.findByTitle(/Table 1/);
    expect(small).toHaveStyle({ width: '44px', height: '44px' });
    expect(screen.getByTitle(/Table 2/)).toHaveStyle({ width: '100px', height: '100px' });
  });

  it('colors chips by their checks, not by a stale status column', async () => {
    // Bug 005c display consistency: an occupied table with no open check shows
    // available; an available table with an open check shows occupied.
    const check = mkCheck({ items: [mkItem(3, 1)] }); // tableId defaults to 't2'
    renderFloorPlan({
      checks: [check],
      tables: [
        mkTable({ id: 't1', status: 'occupied' }),
        mkTable({ id: 't2', name: 'Table 2', status: 'available' }),
      ],
    });

    expect(await screen.findByTitle(/Table 1/)).toHaveClass('bg-emerald-500');
    expect(screen.getByTitle(/Table 2/)).toHaveClass('bg-red-500');
  });

  it('empty-cart tap: consults the send path, creates no check, loads nothing on a free table', async () => {
    // TablesTabsModal's contract: with an empty cart its onTablePress returns
    // false and the tap falls through — the fall-through must not create/send
    // a check (bug 005a) and a single-check table keeps its F3 load behavior.
    const onTablePress = vi.fn(() => false);
    const onTableLoadCheck = vi.fn().mockResolvedValue(true);
    const h = handlers();
    const check = mkCheck({ id: 'c1', items: [mkItem(2, 1)] });
    renderFloorPlan(
      {
        checks: [check],
        onTablePress,
        onTableLoadCheck,
        tables: [mkTable({}), mkTable({ id: 't2', name: 'Table 2', status: 'occupied', x: 200 })],
      },
      h
    );

    await waitFor(() => {
      expect(screen.getByTitle(/Table 1/)).toBeInTheDocument();
    });
    // Free table: the send path is consulted (and answers "not consumed"),
    // the tap stops at selection — no check creation, no load, no network.
    fireEvent.click(screen.getByTitle(/Table 1/));
    expect(onTablePress).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }));
    expect(onTableLoadCheck).not.toHaveBeenCalled();
    expect(h.onCreateCheck).not.toHaveBeenCalled();

    // Single-check table (F3): loads the EXISTING check — never creates one.
    fireEvent.click(screen.getByTitle(/Table 2/));
    await waitFor(() => expect(onTableLoadCheck).toHaveBeenCalledWith('c1'));
    expect(h.onCreateCheck).not.toHaveBeenCalled();
    expect(onTablePress).toHaveBeenCalledTimes(2);
  });

  it('opens the detail panel on tap with a Start Order hero for a free table', async () => {
    const h = handlers();
    renderFloorPlan({}, h);

    await waitFor(() => {
      expect(screen.getByTitle(/Table 1/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTitle(/Table 1/));

    const startOrder = await screen.findByRole('button', { name: 'Start Order' });
    fireEvent.click(startOrder);
    expect(h.onCreateCheck).toHaveBeenCalledWith('t1');
  });

  it('exposes inline Pay on a check card', async () => {
    const check = mkCheck({ items: [mkItem(4, 2)] }); // €8.00
    const h = handlers();
    renderFloorPlan({ checks: [check] }, h);

    await waitFor(() => {
      expect(screen.getByTitle(/Table 2/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTitle(/Table 2/));

    const payButton = await screen.findByRole('button', { name: new RegExp(`Pay ${formatCurrency(8)}`) });
    fireEvent.click(payButton);
    expect(h.onPayCheck).toHaveBeenCalledWith('c1');
  });

  it('shows a Bar section chip when tabs exist, with load/create actions', async () => {
    const tab = mkTab({ items: [mkItem(6, 1)] }); // €6.00
    const h = handlers();
    renderFloorPlan({ tabs: [tab] }, h);

    const barChip = await screen.findByRole('button', { name: 'Bar · 1' });
    fireEvent.click(barChip);

    // Tab cards carry Load, Transfer and Rename (bug 009). Pay happens from
    // the POS (Load then Payment); Add/Edit/Void are gone from the cards.
    expect(await screen.findByText('Tab 7')).toBeInTheDocument();
    const loadButton = await screen.findByRole('button', { name: 'Load' });
    fireEvent.click(loadButton);
    expect(h.onLoadTab).toHaveBeenCalledWith(7);
    expect(screen.getByRole('button', { name: 'Transfer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add cart/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit items' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void' })).not.toBeInTheDocument();

    // Creating a tab goes through the inline name dialog; confirming with a
    // blank input keeps the zero-typing fast path (server auto-names).
    fireEvent.click(screen.getByRole('button', { name: /Open New Tab/ }));
    fireEvent.change(await screen.findByPlaceholderText('Name (optional)'), { target: { value: 'Giulia' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(h.onCreateTab).toHaveBeenCalledWith('Giulia'));
  });

  it('searches and sorts bar tabs client-side', async () => {
    const tabs = [
      mkTab({ id: 1, name: 'Giulia', items: [mkItem(5, 1)], createdAt: '2026-01-01T10:00:00Z' }),
      mkTab({ id: 2, name: 'Marco', items: [mkItem(3, 1)], createdAt: '2026-01-02T10:00:00Z' }),
    ];
    const h = handlers();
    renderFloorPlan({ tabs }, h);

    fireEvent.click(await screen.findByRole('button', { name: 'Bar · 2' }));

    // Search filters by name.
    fireEvent.change(await screen.findByPlaceholderText('Search tabs…'), { target: { value: 'giu' } });
    expect(await screen.findByText('Giulia')).toBeInTheDocument();
    expect(screen.queryByText('Marco')).not.toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Search tabs…'), { target: { value: '' } });

    // Sort by amount: Marco (€3) drops below Giulia (€5).
    fireEvent.change(screen.getByLabelText('Sort tabs'), { target: { value: 'amount' } });
    const cards = screen.getAllByText(/^€\d,\d{2}$/); // formatCurrency uses comma decimals
    expect(cards[0]).toHaveTextContent(formatCurrency(5));
    expect(cards[1]).toHaveTextContent(formatCurrency(3));
  });

  it('opens the shared edit-items modal from a check card and saves the rename', async () => {
    const check = mkCheck({ items: [mkItem(4, 2)] }); // €8.00
    const h = handlers();
    renderFloorPlan({ checks: [check] }, h);

    await waitFor(() => {
      expect(screen.getByTitle(/Table 2/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTitle(/Table 2/));

    fireEvent.click(await screen.findByRole('button', { name: 'Edit items' }));

    const nameInput = await screen.findByLabelText('Name');
    fireEvent.change(nameInput, { target: { value: 'Terrace' } });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Save · ${formatCurrency(8)}`) }));

    await waitFor(() => {
      expect(h.onUpdateCheck).toHaveBeenCalledWith('c1', {
        name: 'Terrace',
        items: [expect.objectContaining({ id: check.items[0].id, quantity: 2 })],
      });
    });
  });

  it('disables Load (not Transfer) on an empty tab card and drops removed actions', async () => {
    // D1/D4: cards carry exactly Load + Transfer; empty tab -> Load greyed out.
    const h = handlers();
    const tab = mkTab({ items: [] });
    renderFloorPlan({ tabs: [tab] }, h);

    fireEvent.click(await screen.findByRole('button', { name: 'Bar · 1' }));

    const load = await screen.findByRole('button', { name: 'Load' });
    expect(load).toBeDisabled();
    expect(load).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Transfer' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Edit items' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add cart/ })).not.toBeInTheDocument();
  });

  it('long-presses a check-free table into the status sheet and reserves it', async () => {
    vi.useFakeTimers();
    try {
      renderFloorPlan({});

      await waitFor(() => {
        expect(screen.getByTitle(/Table 1/)).toBeInTheDocument();
      });

      firePointer(screen.getByTitle(/Table 1/), 'pointerdown', { pointerId: 1 });
      vi.advanceTimersByTime(500);
      firePointer(screen.getByTitle(/Table 1/), 'pointerup', { pointerId: 1 });

      const reserve = await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Reserve' });
      fireEvent.click(reserve);

      expect(updateTableStatusMock).toHaveBeenCalledWith('t1', 'reserved');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not offer the status sheet for a table with open checks', async () => {
    vi.useFakeTimers();
    try {
      const check = mkCheck({ items: [mkItem(1, 1)] });
      renderFloorPlan({ checks: [check] });

      await waitFor(() => {
        expect(screen.getByTitle(/Table 2/)).toBeInTheDocument();
      });

      firePointer(screen.getByTitle(/Table 2/), 'pointerdown', { pointerId: 1 });
      vi.advanceTimersByTime(500);
      firePointer(screen.getByTitle(/Table 2/), 'pointerup', { pointerId: 1 });

      expect(screen.queryByRole('button', { name: 'Reserve' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
