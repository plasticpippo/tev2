import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, describe, it, expect } from 'vitest';
import { MoveItemsModal } from '../../components/floorplan/MoveItemsModal';
import type { Room, Table, TableCheck, Tab, OrderItem } from '../../../shared/types';

// Initialize react-i18next explicitly: nothing else in this file's import
// graph pulls in the i18n module.
import '../i18n';

// VKeyboardInput requires the virtual keyboard provider; replace it with a
// plain input for tests.
vi.mock('../../components/VKeyboardInput', () => ({
  VKeyboardInput: React.forwardRef<HTMLInputElement, Record<string, unknown>>(
    ({ 'k-type': _kType, ...props }, _ref) => <input {...props} />
  ),
}));

// The unified move-items modal replaces the old CheckTransferModal and
// TransferItemsModal: one dialog for every direction (check <-> tab).

let seq = 0;
const mkItem = (name: string, price: number, quantity: number): OrderItem => ({
  id: `item-${name}`,
  variantId: ++seq,
  productId: seq,
  name,
  price,
  quantity,
  effectiveTaxRate: 10,
  taxRateName: 'VAT',
  taxRatePercent: '10',
});

const room: Room = {
  id: 'room1', name: 'Main Dining', createdAt: '', updatedAt: '', tables: [],
};

const mkTable = (id: string, name: string): Table => ({
  id, name, x: 0, y: 0, width: 100, height: 100, status: 'occupied', roomId: 'room1',
  version: 1, createdAt: '', updatedAt: '', room, checks: [],
});

const mkCheck = (id: string, tableId: string, items: OrderItem[]): TableCheck => ({
  id, name: `Check ${id}`, items, status: 'open', tableId,
  createdAt: new Date().toISOString(), updatedAt: '', version: 1,
});

const mkTab = (id: number, items: OrderItem[] = []): Tab => ({
  id, name: `Tab ${id}`, items, createdAt: new Date().toISOString(),
  tillId: 1, tillName: 'Till 1', version: 1,
});

const sourceItems = [mkItem('Beer', 4, 2), mkItem('Coke', 2, 1)];

const defaultProps = () => ({
  isOpen: true,
  onClose: vi.fn(),
  source: { kind: 'check' as const, id: 'c1', name: 'Check 1', items: sourceItems },
  tabs: [mkTab(7)],
  tableChecks: [mkCheck('c2', 't5', [mkItem('Wine', 9, 1)])],
  tables: [mkTable('t5', 'Table 5')],
  onConfirm: vi.fn().mockResolvedValue(undefined),
});

const moveButton = () => screen.getByRole('button', { name: /^Move / });

describe('MoveItemsModal', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  it('shows the disable reason instead of a silently disabled button', async () => {
    render(<MoveItemsModal {...defaultProps()} />);

    await waitFor(() => {
      expect(screen.getByText('Select a destination')).toBeInTheDocument();
    });
    expect(moveButton()).toBeDisabled();

    // Pick a destination but no items yet
    fireEvent.click(screen.getByRole('button', { name: 'Tab 7' }));
    expect(screen.getByText('Choose at least one item')).toBeInTheDocument();
    expect(moveButton()).toBeDisabled();
  });

  it('moves selected quantities to an existing tab', async () => {
    const props = defaultProps();
    render(<MoveItemsModal {...props} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    // + on Beer (qty 2 available) -> move 1
    fireEvent.click(screen.getAllByRole('button', { name: 'Increase quantity' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Tab 7' }));

    const btn = moveButton();
    expect(btn).toHaveTextContent('Move 1 item → Tab 7');
    expect(btn).toBeEnabled();
    fireEvent.click(btn);

    await waitFor(() => {
      expect(props.onConfirm).toHaveBeenCalledWith(
        { kind: 'tab', id: 7 },
        [expect.objectContaining({ id: 'item-Beer', quantity: 1 })]
      );
    });
  });

  it('moves to a table check destination chosen from the Tables group', async () => {
    const props = defaultProps();
    render(<MoveItemsModal {...props} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Increase quantity' })[1]); // Coke
    // Tile is labelled "Table 5 · Check c2 · €9"
    fireEvent.click(screen.getByRole('button', { name: /Table 5 · Check c2/ }));
    fireEvent.click(moveButton());

    await waitFor(() => {
      expect(props.onConfirm).toHaveBeenCalledWith(
        { kind: 'check', id: 'c2' },
        [expect.objectContaining({ id: 'item-Coke', quantity: 1 })]
      );
    });
  });

  it('auto-names a new tab when the rename field is left empty', async () => {
    const props = defaultProps();
    render(<MoveItemsModal {...props} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Increase quantity' })[0]);
    fireEvent.click(screen.getByRole('button', { name: '+ New tab' }));
    fireEvent.click(moveButton());

    await waitFor(() => {
      expect(props.onConfirm).toHaveBeenCalledWith(
        { kind: 'tab' }, // no id, no newName — the server generates "Tab N"
        [expect.objectContaining({ id: 'item-Beer', quantity: 1 })]
      );
    });
  });

  it('uses the typed name for a new tab', async () => {
    const props = defaultProps();
    render(<MoveItemsModal {...props} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Increase quantity' })[0]);
    fireEvent.click(screen.getByRole('button', { name: '+ New tab' }));

    const nameInput = await screen.findByPlaceholderText(/Tab name \(optional/);
    fireEvent.change(nameInput, { target: { value: 'VIP' } });
    fireEvent.click(moveButton());

    await waitFor(() => {
      expect(props.onConfirm).toHaveBeenCalledWith(
        { kind: 'tab', newName: 'VIP' },
        [expect.objectContaining({ id: 'item-Beer', quantity: 1 })]
      );
    });
  });

  it('renders nothing when closed', () => {
    const props = defaultProps();
    render(<MoveItemsModal {...props} isOpen={false} />);
    expect(screen.queryByText('Select a destination')).not.toBeInTheDocument();
  });
});
