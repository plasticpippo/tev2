import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { SendToTableModal } from '../../components/SendToTableModal';
import type { Room, Table, TableCheck, OrderItem } from '../../../shared/types';

// The modal renders while ToastContext/i18n services are imported; initialize
// i18n explicitly and stub the toast hook.
import '../i18n';

const addToast = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast }),
}));

const saveTableCheckMock = vi.fn();
const appendTableCheckItemsMock = vi.fn();
vi.mock('../../services/apiService', () => ({
  saveTableCheck: (...args: unknown[]) => saveTableCheckMock(...args),
  appendTableCheckItems: (...args: unknown[]) => appendTableCheckItemsMock(...args),
}));

const room: Room = {
  id: 'room1',
  name: 'Main',
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2023-01-01T00:00:00Z',
  tables: [],
};

const mkItem = (id: string, price: number): OrderItem => ({
  id,
  variantId: 1,
  productId: 1,
  name: id,
  price,
  quantity: 1,
  effectiveTaxRate: 0.1,
  taxRateName: 'VAT',
  taxRatePercent: 10,
});

const mkTable = (overrides: Partial<Table>): Table => ({
  id: 't1',
  name: 'Table 1',
  x: 0,
  y: 0,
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
  createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  updatedAt: '2023-01-01T00:00:00Z',
  version: 1,
  ...overrides,
});

const cart = [mkItem('pizza', 8), mkItem('water', 2)]; // €10.00

const renderModal = (props: Partial<Parameters<typeof SendToTableModal>[0]> = {}) =>
  render(
    <SendToTableModal
      isOpen
      onClose={vi.fn()}
      tables={[mkTable({}), mkTable({ id: 't2', name: 'Table 2', status: 'occupied', x: 200 })]}
      tableChecks={[]}
      orderItems={cart}
      {...props}
    />
  );

describe('SendToTableModal', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
    addToast.mockClear();
    saveTableCheckMock.mockReset();
    appendTableCheckItemsMock.mockReset();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('renders all tables with occupied ones first, seated minutes and running totals', async () => {
    renderModal({
      tableChecks: [mkCheck({ items: [mkItem('pasta', 12.5)] })],
    });

    await screen.findByText('Table 2'); // wait for i18n/render
    const buttons = screen.getAllByRole('button');
    // Table 2 (occupied) comes before Table 1
    const names = buttons.map(b => b.textContent ?? '');
    expect(names.findIndex(n => n.includes('Table 2'))).toBeLessThan(
      names.findIndex(n => n.includes('Table 1'))
    );
    // Occupied table shows its running order total and seated-minutes chip
    const occupied = buttons.find(b => (b.textContent ?? '').includes('Table 2'))!;
    expect(occupied).toHaveTextContent('€12.50');
    expect(occupied).toHaveTextContent('12 min');
    // Cart total footer
    expect(screen.getByText('€10.00')).toBeInTheDocument();
  });

  it('sends the cart: get-or-create order then append, toasts and closes', async () => {
    const onClose = vi.fn();
    const existing = mkCheck({ tableId: 't2', items: [mkItem('pasta', 12.5)] });
    saveTableCheckMock.mockResolvedValue(existing); // get-or-create returns the open order
    appendTableCheckItemsMock.mockResolvedValue(
      mkCheck({ tableId: 't2', items: [...existing.items, ...cart] })
    );
    renderModal({ tableChecks: [existing], onClose });

    fireEvent.click(await screen.findByText('Table 2'));

    await waitFor(() => {
      expect(saveTableCheckMock).toHaveBeenCalledWith(
        expect.objectContaining({ tableId: 't2', id: existing.id, version: existing.version })
      );
      expect(appendTableCheckItemsMock).toHaveBeenCalledWith(existing.id, cart);
    });
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(
        expect.stringContaining('Order sent to Table 2'),
        'success',
        4000
      );
      expect(addToast).toHaveBeenCalledWith(
        expect.stringContaining('€22.50'),
        'success',
        4000
      );
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('shows an error toast and stays open when the send fails', async () => {
    const onClose = vi.fn();
    saveTableCheckMock.mockRejectedValue(new Error('network down'));
    renderModal({ onClose });

    fireEvent.click(await screen.findByText('Table 1'));

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('network down', 'error', 5000);
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
