import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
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
