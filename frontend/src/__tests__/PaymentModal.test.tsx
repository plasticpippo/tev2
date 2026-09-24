import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { PaymentModal } from '../../components/PaymentModal';
import type { OrderItem, TaxSettings } from '../../../shared/types';
import { formatCurrency } from '../../utils/formatting';

// Initialize react-i18next explicitly: nothing else in this file's import
// graph pulls in the i18n module.
import '../i18n';

// The modal shows the admin-only discount section; tip is available to all.
vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({ currentUser: { id: 1, name: 'Admin', role: 'Admin' } }),
}));

const orderItems: OrderItem[] = [
  {
    id: 'item-1',
    variantId: 1,
    productId: 1,
    name: 'Pizza',
    price: 10,
    quantity: 2,
    effectiveTaxRate: 0.22,
    taxRateId: null,
    taxRateName: 'Standard',
    taxRatePercent: 22,
  },
];

const taxSettings: TaxSettings = { mode: 'inclusive' };

const props = {
  onClose: vi.fn(),
  orderItems,
  taxSettings,
  settings: null,
  onConfirmPayment: vi.fn(),
};

// The modal stays mounted and only renders null while closed — state that is
// not reset on open leaks from the previous customer's payment (bug 1.1: a
// stale tip/discount silently charged to the next order).
describe('PaymentModal tip/discount reset on reopen (bug 1.1)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  const renderModal = (isOpen: boolean) =>
    render(<PaymentModal {...props} isOpen={isOpen} />);

  it('resets tip, discount and discount reason when reopened', async () => {
    const { rerender } = renderModal(true);

    // Cashier sets a tip, a discount and a reason for the current customer.
    // The admin discount section is collapsed by default — expand it first.
    const increaseTip = await screen.findByRole('button', { name: 'Increase tip' });
    fireEvent.click(increaseTip);
    fireEvent.click(increaseTip);
    fireEvent.click(screen.getByRole('button', { name: 'Discount', expanded: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase discount' }));
    fireEvent.change(screen.getByPlaceholderText('Enter reason for discount...'), {
      target: { value: 'staff meal' },
    });
    // Tip appears in the stepper and again in the totals summary; the discount
    // totals row is rendered as "-€1,00" so only the stepper matches exactly.
    expect(screen.getAllByText(formatCurrency(2))).toHaveLength(2);
    expect(screen.getAllByText(formatCurrency(1))).toHaveLength(1);

    // Modal closes (stays mounted, renders null) and reopens for the next order
    rerender(<PaymentModal {...props} isOpen={false} />);
    expect(screen.queryByRole('button', { name: 'Increase tip' })).not.toBeInTheDocument();

    rerender(<PaymentModal {...props} isOpen />);
    expect(screen.queryByText(formatCurrency(2))).not.toBeInTheDocument();
    expect(screen.queryByText(formatCurrency(1))).not.toBeInTheDocument();
    // Tip (stepper + totals row) is back to zero; the discount stepper (third
    // €0,00 in the old layout) only renders once the section is expanded
    expect(screen.getAllByText(formatCurrency(0))).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Discount', expanded: false }));
    expect(screen.getByPlaceholderText('Enter reason for discount...')).toHaveValue('');
  });
});
