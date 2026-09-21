import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { PaymentModal } from '../../components/PaymentModal';
import type { OrderItem, TaxSettings } from '../../../shared/types';
import { formatCurrency } from '../../utils/formatting';

// Initialize react-i18next explicitly: nothing else in this file's import
// graph pulls in the i18n module.
import '../i18n';

vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({ currentUser: { id: 1, name: 'Cashier', role: 'Cashier' } }),
}));

const mk = (id: string, price: number, quantity = 1): OrderItem => ({
  id,
  variantId: 1,
  productId: 1,
  name: id,
  price,
  quantity,
  effectiveTaxRate: 0.1,
  taxRateName: 'VAT',
  taxRatePercent: 10,
});

const taxSettings: TaxSettings = { mode: 'inclusive' };

// Three lines: 5.00, 3.00, 2.50 → outstanding €10.50
const orderItems = [mk('big', 5), mk('mid', 3), mk('cheap', 2.5)];

const tableOrder = { checkId: 'c1', items: orderItems };

const baseProps = {
  onClose: vi.fn(),
  taxSettings,
  settings: null,
};

const renderSplit = (
  props: Partial<React.ComponentProps<typeof PaymentModal>> = {},
  onPayOrderItems = vi.fn().mockResolvedValue({ id: 'c1', items: [] })
) => {
  render(
    <PaymentModal
      {...baseProps}
      isOpen
      orderItems={orderItems}
      tableOrder={tableOrder}
      onPayOrderItems={onPayOrderItems}
      {...props}
    />
  );
  return { onPayOrderItems };
};

describe('PaymentModal split-payment (table order)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('items mode: tap-to-toggle lines, running selected total, confirm posts exact items+amount', async () => {
    const { onPayOrderItems } = renderSplit();

    fireEvent.click(screen.getByText(/big × 1/));
    fireEvent.click(screen.getByText(/cheap × 1/));

    // Selected total = 5.00 + 2.50
    expect(screen.getByText(formatCurrency(7.5))).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(onPayOrderItems).toHaveBeenCalledWith('c1', expect.objectContaining({
        amount: 7.5,
        items: expect.arrayContaining([
          expect.objectContaining({ id: 'big' }),
          expect.objectContaining({ id: 'cheap' }),
        ]),
        method: 'Cash',
        idempotencyKey: expect.any(String),
      }));
    });
    // items list must NOT include the untoggled line
    const payload = onPayOrderItems.mock.calls[0][1];
    expect(payload.items.map((i: OrderItem) => i.id).sort()).toEqual(['big', 'cheap']);
  });

  it('amount mode: typing an amount derives the largest-first whole-item coverage', async () => {
    const { onPayOrderItems } = renderSplit();

    // €8 covers 5.00 + 3.00 exactly (2.50 doesn't fit)
    fireEvent.change(await screen.findByLabelText('Custom amount'), { target: { value: '8' } });

    expect(await screen.findByText(/covers 2 item\(s\)/)).toBeInTheDocument();
    expect(screen.getByText(/big × 1, mid × 1/)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /Pay with CARD/ }));

    await waitFor(() => {
      expect(onPayOrderItems).toHaveBeenCalledWith('c1', expect.objectContaining({
        amount: 8,
        method: 'Card',
      }));
    });
    const payload = onPayOrderItems.mock.calls[0][1];
    expect(payload.items.map((i: OrderItem) => i.id).sort()).toEqual(['big', 'mid']);
  });

  it('amount too small to cover any whole item disables confirm', async () => {
    renderSplit();
    fireEvent.change(await screen.findByLabelText('Custom amount'), { target: { value: '1' } });
    expect(await screen.findByText(/doesn't cover any whole item/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Pay with CASH/ })).toBeDisabled();
  });

  it('after a partial payment the modal stays open on the remaining items', async () => {
    const onPayOrderItems = vi.fn().mockResolvedValue({ id: 'c1', items: [mk('mid', 3)] });
    renderSplit({}, onPayOrderItems);

    fireEvent.click(screen.getByText(/big × 1/));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      // Remaining lines: mid €3.00 + cheap €2.50 → outstanding €5.50
      expect(screen.getByText(/mid × 1/)).toBeInTheDocument();
      expect(screen.getByText(/cheap × 1/)).toBeInTheDocument();
      expect(screen.getByText(/Outstanding/).parentElement).toHaveTextContent(formatCurrency(5.5));
    });
    // Modal still open for the next split; pay buttons disabled until the
    // staff taps the next items (selection was cleared by the payment).
    expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeInTheDocument();
  });

  it('shows Done (no pay buttons) once every item is paid', async () => {
    const onPayOrderItems = vi.fn().mockResolvedValue({ id: 'c1', items: [] });
    renderSplit({}, onPayOrderItems);

    // Select all three lines and pay → fully paid
    fireEvent.click(screen.getByText(/big × 1/));
    fireEvent.click(screen.getByText(/mid × 1/));
    fireEvent.click(screen.getByText(/cheap × 1/));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Pay with CASH/ })).not.toBeInTheDocument();
  });

  it('a failed payment keeps the modal open with the selection intact', async () => {
    const onPayOrderItems = vi.fn().mockResolvedValue(null);
    renderSplit({}, onPayOrderItems);

    fireEvent.click(screen.getByText(/big × 1/));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(onPayOrderItems).toHaveBeenCalled();
    });
    // Selection preserved, still open for retry (line still shows ✓)
    const bigLine = screen.getByText(/big × 1/).closest('button')!;
    expect(bigLine).toHaveTextContent('✓');
  });
});
