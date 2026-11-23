import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, describe, it, expect } from 'vitest';
import { EditItemsModal } from '../../components/floorplan/EditItemsModal';
import { formatCurrency } from '../../utils/formatting';
import type { OrderItem } from '../../../shared/types';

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

// The shared edit-items modal: one dialog for renaming any open order (bar
// tab or table check) and adjusting its item quantities with large touch
// targets. Draft-local — nothing is written until Save.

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

const defaultProps = () => ({
  isOpen: true,
  onClose: vi.fn(),
  source: {
    kind: 'tab' as const,
    id: 7,
    name: 'Tab 7',
    items: [mkItem('Beer', 4, 2), mkItem('Coke', 2, 1)],
  },
  onSave: vi.fn().mockResolvedValue(undefined),
});

const saveButton = () => screen.getByRole('button', { name: /^Save · €/ });

describe('EditItemsModal', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  it('renders the source name prefilled and one row per item', async () => {
    render(<EditItemsModal {...defaultProps()} />);

    const nameInput = await screen.findByLabelText('Name');
    expect(nameInput).toHaveValue('Tab 7');
    expect(screen.getByText('Beer')).toBeInTheDocument();
    expect(screen.getByText('Coke')).toBeInTheDocument();
    expect(saveButton()).toHaveTextContent(`Save · ${formatCurrency(10)}`); // 4*2 + 2*1
  });

  it('floors the decrease stepper at quantity 1 and never deletes silently', async () => {
    render(<EditItemsModal {...defaultProps()} />);

    await waitFor(() => {
      expect(screen.getByText('Coke')).toBeInTheDocument();
    });

    // Coke starts at 1: − is disabled (removal is the explicit ✕ button).
    const decreaseButtons = screen.getAllByRole('button', { name: 'Decrease quantity' });
    expect(decreaseButtons[0]).toBeEnabled(); // Beer at 2
    expect(decreaseButtons[1]).toBeDisabled(); // Coke at 1
  });

  it('increments quantities and updates the running total', async () => {
    render(<EditItemsModal {...defaultProps()} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Increase quantity' })[0]); // Beer 2 -> 3
    expect(saveButton()).toHaveTextContent(`Save · ${formatCurrency(14)}`); // 4*3 + 2*1
  });

  it('removes a row only via the explicit remove button', async () => {
    render(<EditItemsModal {...defaultProps()} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove item' })[1]); // Coke
    expect(screen.queryByText('Coke')).not.toBeInTheDocument();
    expect(saveButton()).toHaveTextContent(`Save · ${formatCurrency(8)}`); // 4*2 only
  });

  it('saves the trimmed name and edited items, then closes', async () => {
    const props = defaultProps();
    render(<EditItemsModal {...props} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  VIP  ' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Increase quantity' })[0]); // Beer -> 3
    fireEvent.click(saveButton());

    await waitFor(() => {
      expect(props.onSave).toHaveBeenCalledWith({
        name: 'VIP',
        items: [
          expect.objectContaining({ id: 'item-Beer', quantity: 3 }),
          expect.objectContaining({ id: 'item-Coke', quantity: 1 }),
        ],
      });
      expect(props.onClose).toHaveBeenCalled();
    });
  });

  it('disables Save and shows a hint when the name is empty', async () => {
    render(<EditItemsModal {...defaultProps()} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText('Name is required')).toBeInTheDocument();
  });

  it('discards the draft on Cancel', async () => {
    const props = defaultProps();
    render(<EditItemsModal {...props} />);

    await waitFor(() => {
      expect(screen.getByText('Beer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove item' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(props.onSave).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalled();
  });

  it('renders nothing when closed', () => {
    const props = defaultProps();
    render(<EditItemsModal {...props} isOpen={false} />);
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
  });
});
