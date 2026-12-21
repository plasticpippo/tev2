import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeAll, beforeEach, describe, it, expect } from 'vitest';
import { BarTabsView } from '../../components/floorplan/BarTabsView';
import type { Tab, OrderItem } from '../../../shared/types';

// Mocking VKeyboardInput cuts the import chain that normally initializes
// react-i18next, so initialize it explicitly (labels assert real locale text).
import '../i18n';
import i18n from '../i18n';

// The virtual keyboard provider isn't part of this test surface; render a
// plain input instead (same approach as TablesTabsModal.test.tsx).
vi.mock('../../components/VKeyboardInput', () => ({
  VKeyboardInput: React.forwardRef<HTMLInputElement, Record<string, unknown>>(
    (props, _ref) => <input {...props} />
  ),
}));

// Bug 009: rename goes service-direct (FloorPlanView's updateTableStatus
// precedent); mock the service so the flow asserts the call, not the network.
const renameTabMock = vi.fn();
vi.mock('../../services/transactionService', () => ({
  renameTab: (...args: unknown[]) => renameTabMock(...args),
}));

// Errors surface as toasts; mock the context like FloorPlanView.test does.
vi.mock('../../contexts/ToastContext', () => {
  const addToast = vi.fn();
  return { useToast: () => ({ addToast }) };
});
import { useToast } from '../../contexts/ToastContext';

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
  onLoadTab: vi.fn(),
  onMoveTab: vi.fn(),
  onCreateTab: vi.fn().mockResolvedValue(undefined),
});

const renderView = (
  props: {
    tabs?: Tab[];
    onAddToTab?: (tab: Tab) => void;
    cartHasItems?: boolean;
    activeTabId?: number | null;
    onCloseTab?: (tab: Tab) => void;
  } = {},
  handlers = baseHandlers()
) =>
  render(
    <BarTabsView
      tabs={props.tabs ?? [mkTab({ items: [mkItem(4)] })]}
      cartHasItems={props.cartHasItems ?? false}
      onAddToTab={props.onAddToTab}
      activeTabId={props.activeTabId ?? null}
      onCloseTab={props.onCloseTab}
      {...handlers}
    />
  );

describe('BarTabsView add-to-tab', () => {
  beforeAll(async () => {
    localStorage.setItem('i18nextLng', 'en');
    await i18n.changeLanguage('en');
  });

  beforeEach(() => {
    seq = 0;
  });

  it('renders no Add button when the cart is empty (nothing to add)', async () => {
    renderView({ onAddToTab: vi.fn() });

    // Wait for the lazy-loaded pos namespace before asserting absence.
    expect(await screen.findByRole('button', { name: 'Load' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to tab' })).not.toBeInTheDocument();
  });

  it('renders no Add button when onAddToTab is not wired (FloorPlanView path)', async () => {
    renderView({ cartHasItems: true });

    expect(await screen.findByRole('button', { name: 'Load' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to tab' })).not.toBeInTheDocument();
  });

  it('renders Add next to Load when a cart is standing; click hands over the tab', async () => {
    const onAddToTab = vi.fn();
    renderView({ onAddToTab, cartHasItems: true });

    const add = await screen.findByRole('button', { name: 'Add to tab' });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    expect(onAddToTab).toHaveBeenCalledTimes(1);
    expect(onAddToTab).toHaveBeenCalledWith(expect.objectContaining({ id: 7, name: 'Tab 7' }));
  });

  it('Add appends to an empty tab too: Load stays greyed while Add is enabled', async () => {
    renderView({ tabs: [mkTab({ items: [] })], onAddToTab: vi.fn(), cartHasItems: true });

    // D4 untouched: the empty tab's LOAD is permanently greyed...
    expect(await screen.findByRole('button', { name: 'Load' })).toBeDisabled();
    // ...but Add lets the cart fill it.
    expect(screen.getByRole('button', { name: 'Add to tab' })).toBeEnabled();
  });

  it('Add is disabled for the tab already loaded in the cart, with a tooltip', async () => {
    const onAddToTab = vi.fn();
    renderView({ onAddToTab, cartHasItems: true, activeTabId: 7 });

    const add = await screen.findByRole('button', { name: 'Add to tab' });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', 'This tab is already loaded in the cart');
    fireEvent.click(add);
    expect(onAddToTab).not.toHaveBeenCalled();
  });
});

describe('BarTabsView close-tab', () => {
  beforeAll(async () => {
    localStorage.setItem('i18nextLng', 'en');
    await i18n.changeLanguage('en');
  });

  it('renders Close only on empty tabs; click hands over the tab', async () => {
    const onCloseTab = vi.fn();
    renderView({
      tabs: [mkTab({ id: 7, items: [] }), mkTab({ id: 8, name: 'Tab 8', items: [mkItem(5)] })],
      onCloseTab,
    });

    const close = await screen.findByRole('button', { name: 'Close' });
    fireEvent.click(close);
    expect(onCloseTab).toHaveBeenCalledTimes(1);
    expect(onCloseTab).toHaveBeenCalledWith(expect.objectContaining({ id: 7, items: [] }));
    // One Close per list: the non-empty card has none.
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1);
  });

  it('renders no Close button when onCloseTab is not wired', async () => {
    renderView({ tabs: [mkTab({ items: [] })] });

    expect(await screen.findByRole('button', { name: 'Load' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  });
});

describe('BarTabsView rename (bug 009)', () => {
  beforeAll(async () => {
    localStorage.setItem('i18nextLng', 'en');
    await i18n.changeLanguage('en');
  });

  beforeEach(() => {
    renameTabMock.mockReset();
    renameTabMock.mockResolvedValue({ id: 7, name: 'renamed', items: [], createdAt: '', tillId: 1, tillName: 'T', version: 2 });
  });

  it('opens the form pre-filled and saves via renameTab with the tab version', async () => {
    renderView({ tabs: [mkTab({ id: 7, name: 'Tab 7', version: 3 })] });

    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));

    const dialog = await screen.findByRole('dialog', { name: 'Rename tab' });
    const input = within(dialog).getByDisplayValue('Tab 7');
    fireEvent.change(input, { target: { value: 'Friday crew' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    // renameTab -> PUT /api/tabs/7 { name, version }; the tabs list refresh
    // rides the service's notifyUpdates -> GlobalDataContext refetch.
    await waitFor(() => expect(renameTabMock).toHaveBeenCalledWith(7, 'Friday crew', 3));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Rename tab' })).not.toBeInTheDocument()
    );
  });

  it('a blank rename is refused locally and keeps the form open', async () => {
    renderView({ tabs: [mkTab({ id: 7, name: 'Tab 7' })] });

    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename tab' });
    fireEvent.change(within(dialog).getByDisplayValue('Tab 7'), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(renameTabMock).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Rename tab' })).toBeInTheDocument();
  });

  it('Cancel closes the form without calling the service', async () => {
    renderView({ tabs: [mkTab({ id: 7, name: 'Tab 7' })] });

    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(renameTabMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Rename tab' })).not.toBeInTheDocument();
  });

  it('a failed rename toasts the server reason and keeps the form open', async () => {
    renameTabMock.mockRejectedValueOnce(new Error('A tab with this name already exists'));
    const { addToast } = useToast();
    renderView({ tabs: [mkTab({ id: 7, name: 'Tab 7' })] });

    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename tab' });
    fireEvent.change(within(dialog).getByDisplayValue('Tab 7'), { target: { value: 'Dup' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith('A tab with this name already exists', 'error', 5000)
    );
    expect(screen.getByRole('dialog', { name: 'Rename tab' })).toBeInTheDocument();
  });
});

describe('BarTabsView loaded-tab row highlight (bug 006b)', () => {
  beforeAll(async () => {
    localStorage.setItem('i18nextLng', 'en');
    await i18n.changeLanguage('en');
  });

  it('the tab loaded in the cart carries the amber selected treatment', async () => {
    const { container } = renderView({
      tabs: [mkTab({ id: 7, items: [mkItem(4)] }), mkTab({ id: 8, name: 'Tab 8', items: [mkItem(5)] })],
      activeTabId: 8,
    });
    await screen.findByText('Tab 8');

    const highlighted = container.querySelectorAll('.ring-amber-400');
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0]).toHaveTextContent('Tab 8');
    expect(highlighted[0]).not.toHaveTextContent('Tab 7');
    // The loaded row is the only one wearing the amber selected border too.
    expect(highlighted[0]).toHaveClass('border-amber-400');
  });

  it('rows stay unhighlighted when no tab is loaded', async () => {
    const { container } = renderView({
      tabs: [mkTab({ id: 7, items: [mkItem(4)] }), mkTab({ id: 8, name: 'Tab 8', items: [mkItem(5)] })],
    });
    await screen.findByText('Tab 8');

    expect(container.querySelectorAll('.ring-amber-400')).toHaveLength(0);
  });
});
