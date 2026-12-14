import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect, beforeAll } from 'vitest';
import { PaymentModal } from '../../components/PaymentModal';
import { ToastProvider } from '../../contexts/ToastContext';
import ToastContainer from '../../components/ToastContainer';
import type { OrderItem, TaxSettings } from '../../../shared/types';
import { formatCurrency } from '../../utils/formatting';

// Initialize react-i18next explicitly: nothing else in this file's import
// graph pulls in the i18n module.
import i18n from '../i18n';

// The 'pos' namespace loads lazily (dynamic import); await it so the first
// render already has translations regardless of test ordering/filtering.
beforeAll(async () => {
  await i18n.loadNamespaces('pos');
  await i18n.changeLanguage('en');
});

vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({ currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'Cashier', role: 'Cashier' } }),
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
  orderItems,
  taxSettings,
  settings: null,
};

const renderSplit = (
  props: Partial<React.ComponentProps<typeof PaymentModal>> = {},
  onPayOrderItems = vi.fn().mockResolvedValue({ id: 'c1', items: [] })
) => {
  const utils = render(
    <ToastProvider>
      <PaymentModal
        {...baseProps}
        isOpen
        orderItems={orderItems}
        tableOrder={tableOrder}
        onPayOrderItems={onPayOrderItems}
        {...props}
      />
      <ToastContainer />
    </ToastProvider>
  );
  return { onPayOrderItems, rerender: utils.rerender };
};

const renderCartPartial = (
  props: Partial<React.ComponentProps<typeof PaymentModal>> = {},
  onConfirmPartialPayment = vi.fn().mockResolvedValue(true)
) => {
  const utils = render(
    <ToastProvider>
      <PaymentModal
        {...baseProps}
        isOpen
        orderItems={orderItems}
        onConfirmPartialPayment={onConfirmPartialPayment}
        {...props}
      />
      <ToastContainer />
    </ToastProvider>
  );
  return { onConfirmPartialPayment, rerender: utils.rerender };
};

const switchTo = async (label: string | RegExp) => {
  fireEvent.click(await screen.findByRole('button', { name: label }));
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

  it('after a partial payment the modal stays open on the refreshed remainder (no double subtraction)', async () => {
    const onPayOrderItems = vi.fn().mockResolvedValue({ id: 'c1', items: [mk('mid', 3)] });
    const { rerender } = render(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={orderItems}
        tableOrder={tableOrder}
        onPayOrderItems={onPayOrderItems}
        />
      <ToastContainer />
    </ToastProvider>
    );

    fireEvent.click(screen.getByText(/big × 1/));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(onPayOrderItems).toHaveBeenCalled();
    });

    // Parent refreshes the check (paid lines are gone from the source of truth)
    const remainder = [mk('mid', 3), mk('cheap', 2.5)];
    rerender(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={remainder}
        tableOrder={{ checkId: 'c1', items: remainder }}
        onPayOrderItems={onPayOrderItems}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );

    await waitFor(() => {
      // Outstanding €5.50 — paid 'big' subtracted exactly once (by the parent)
      expect(screen.getByText('Still to pay').parentElement).toHaveTextContent(formatCurrency(5.5));
    });
    expect(screen.getByText(/mid × 1/)).toBeInTheDocument();
    expect(screen.getByText(/cheap × 1/)).toBeInTheDocument();
    // Modal still open for the next split; pay buttons disabled until the
    // staff taps the next items (selection was cleared by the payment).
    expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeInTheDocument();
  });

  it('shows Done (no pay buttons) once every item is paid', async () => {
    const onPayOrderItems = vi.fn().mockResolvedValue({ id: 'c1', items: [] });
    const { rerender } = render(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={orderItems}
        tableOrder={tableOrder}
        onPayOrderItems={onPayOrderItems}
        />
      <ToastContainer />
    </ToastProvider>
    );

    // Select all three lines and pay → parent refreshes to an empty check
    fireEvent.click(screen.getByText(/big × 1/));
    fireEvent.click(screen.getByText(/mid × 1/));
    fireEvent.click(screen.getByText(/cheap × 1/));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));
    await waitFor(() => {
      expect(onPayOrderItems).toHaveBeenCalled();
    });
    rerender(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={[]}
        tableOrder={{ checkId: 'c1', items: [] }}
        onPayOrderItems={onPayOrderItems}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );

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

  it('equal parts: hint shows per-part amount and parts left; confirm pays one part per unit quantities', async () => {
    const { onPayOrderItems, rerender } = renderSplit();
    await switchTo('Equal parts');
    fireEvent.click(screen.getByRole('button', { name: '3' }));

    // 3 parts of €10.50 → target €3.50/part; greedy cheapest-first picks the
    // €2.50 unit for part 1 (all 3 payments still ahead)
    expect(await screen.findByText(/Each payment: .*2,50.*3 left/)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(onPayOrderItems).toHaveBeenCalledWith('c1', expect.objectContaining({
        amount: 2.5,
        method: 'Cash',
      }));
    });
    const payload = onPayOrderItems.mock.calls[0][1];
    expect(payload.items.map((i: OrderItem) => i.id)).toEqual(['cheap']);
    // Per-unit lines (quantity 1)
    expect(payload.items.every((i: OrderItem) => i.quantity === 1)).toBe(true);

    // Parent refreshes the check: big 5.00 + mid 3.00 remain (8.00)
    const remainder = [mk('big', 5), mk('mid', 3)];
    rerender(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={remainder}
        tableOrder={{ checkId: 'c1', items: remainder }}
        onPayOrderItems={onPayOrderItems}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );

    // Readout shows the CHOSEN parts (3 ppl); 2 units left < 3 parts → capped hint
    expect(screen.getByText('3 ppl')).toBeInTheDocument();
    expect(screen.getByText('Only 2 item(s) left — parts capped at 2.')).toBeInTheDocument();
    // 2 parts left of 3 (target €4.00 → only mid 3.00 fits this payment)
    expect(await screen.findByText(/Each payment: .*3,00.*2 left/)).toBeInTheDocument();
    expect(screen.getByText('Still to pay').parentElement).toHaveTextContent(formatCurrency(8));
  });

  it('pay single items: every tap accumulates one unit; right-pane tap removes one; clear empties', async () => {
    const pizza = [mk('pizza', 4, 3)];
    const { onPayOrderItems, rerender } = renderSplit({ orderItems: pizza, tableOrder: { checkId: 'c1', items: pizza } });
    await switchTo('Pay single items');

    // Left pane shows 3 × pizza with a per-unit chip; tap twice → 2 units
    expect(screen.getByText(/3 × pizza/)).toBeInTheDocument();
    const pizzaLine = screen.getByText(/3 × pizza/).closest('button')!;
    fireEvent.click(pizzaLine);
    fireEvent.click(pizzaLine);
    // 2 × €4,00 — one span on the right-pane entry, one in "This payment"
    expect(screen.getAllByText(formatCurrency(8))).toHaveLength(2);

    // Remove one unit from the right pane (the paying list holds 2 × pizza)
    fireEvent.click(screen.getByRole('button', { name: /Remove from payment: pizza/ }));
    expect(await screen.findByText(/^1 × pizza$/)).toBeInTheDocument();
    // The paying list shows 1 unit (€4,00); the "This payment" total matches too
    expect(screen.getAllByText(formatCurrency(4))).toHaveLength(2);

    // Re-add one and clear everything
    fireEvent.click(pizzaLine);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText(/Remove from payment/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeDisabled();

    // Pay the 2 accumulated units
    fireEvent.click(pizzaLine);
    fireEvent.click(pizzaLine);
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CARD/ }));

    await waitFor(() => {
      expect(onPayOrderItems).toHaveBeenCalledWith('c1', expect.objectContaining({
        amount: 8,
        method: 'Card',
      }));
    });
    // Per-unit quantity-1 lines (backend merges by id)
    const payload = onPayOrderItems.mock.calls[0][1];
    expect(payload.items).toHaveLength(2);
    expect(payload.items.every((i: OrderItem) => i.id === 'pizza' && i.quantity === 1)).toBe(true);

    // Parent refreshes the check to the remainder (1 × pizza left)
    const remainder = [mk('pizza', 4, 1)];
    rerender(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={remainder}
        tableOrder={{ checkId: 'c1', items: remainder }}
        onPayOrderItems={onPayOrderItems}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );
    // After paying 2 of 3 units, one unit remains in the left pane
    expect(await screen.findByText(/1 × pizza/)).toBeInTheDocument();
  });
});

describe('PaymentModal split-payment (regular cart flow via onConfirmPartialPayment)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('equal parts: confirm calls onConfirmPartialPayment with per-unit items; remainder comes from refreshed props', async () => {
    const { onConfirmPartialPayment, rerender } = renderCartPartial();
    await switchTo('Equal parts');

    // Target €3.50 → part 1 = €2.50 (cheap unit)
    expect(await screen.findByText(/Each payment: .*2,50.*2 left/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CARD/ }));

    await waitFor(() => {
      expect(onConfirmPartialPayment).toHaveBeenCalledWith(
        'Card',
        expect.arrayContaining([
          expect.objectContaining({ id: 'cheap', quantity: 1 }),
        ]),
        0,
        expect.any(String),
        undefined,
        'none',
        undefined
      );
    });

    // Provider accepted → parent replaces the cart with the remainder
    const remainder = [mk('big', 5), mk('mid', 3)];
    rerender(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={remainder}
        onConfirmPartialPayment={onConfirmPartialPayment}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );

    // No double subtraction: outstanding is the remainder (8.00), not less
    expect(await screen.findByText('Still to pay')).toBeInTheDocument();
    expect(screen.getByText('Still to pay').parentElement).toHaveTextContent(formatCurrency(8));
    expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeInTheDocument();
  });

  it('pay single items: accumulates taps, posts paying list, shows allPaid when parent empties the cart', async () => {
    const { onConfirmPartialPayment, rerender } = renderCartPartial();
    await switchTo('Pay single items');

    // Pay the whole cart line by line → parent refreshes to empty → allPaid
    fireEvent.click(screen.getByText(/1 × big/).closest('button')!);
    fireEvent.click(screen.getByText(/1 × mid/).closest('button')!);
    fireEvent.click(screen.getByText(/1 × cheap/).closest('button')!);
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(onConfirmPartialPayment).toHaveBeenCalledTimes(1);
    });
    rerender(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={[]}
        onConfirmPartialPayment={onConfirmPartialPayment}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );
    expect(await screen.findByText('All items paid')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay with CASH/ })).not.toBeInTheDocument();
  });

  it('a failed partial payment (false) keeps the selection and stays open', async () => {
    const { onConfirmPartialPayment } = renderCartPartial({}, vi.fn().mockResolvedValue(false));
    await switchTo('Pay single items');

    fireEvent.click(screen.getByText(/1 × big/).closest('button')!);
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(onConfirmPartialPayment).toHaveBeenCalled();
    });
    // Selection intact: big still on the paying list (right-pane entry exists),
    // nothing subtracted
    expect(screen.getByRole('button', { name: /Remove from payment: big/ })).toBeInTheDocument();
    expect(screen.getByText(/Paying now/)).toBeInTheDocument();
  });

  it('cart partial payment: paid unit is not subtracted twice — unpaid sibling survives the parent refresh', async () => {
    // 2 × €4.00 pizza; pay ONE unit, parent refreshes the cart to 1 × pizza.
    const onConfirmPartialPayment = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={[mk('pizza', 4, 2)]}
        onConfirmPartialPayment={onConfirmPartialPayment}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );
    await switchTo('Pay single items');

    const pizzaLine = screen.getByText(/2 × pizza/).closest('button')!;
    fireEvent.click(pizzaLine); // 1 unit on the paying list
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => {
      expect(onConfirmPartialPayment).toHaveBeenCalledTimes(1);
    });

    // Parent refreshes orderItems to the remainder (1 × pizza)
    rerender(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={[mk('pizza', 4, 1)]}
        onConfirmPartialPayment={onConfirmPartialPayment}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );

    // The sibling unit must still be shown and outstanding must be €4.00
    // (double subtraction would drop it and show €0.00 / allPaid).
    expect(await screen.findByText(/1 × pizza/)).toBeInTheDocument();
    expect(screen.getByText('Still to pay').parentElement).toHaveTextContent(formatCurrency(4));
  });

  it('no onConfirmPartialPayment → plain cart flow, no split switcher', () => {
    render(
    <ToastProvider>
        <PaymentModal
        {...baseProps}
        isOpen
        orderItems={orderItems}
        onConfirmPayment={vi.fn()}
        />
      <ToastContainer />
    </ToastProvider>
    );
    expect(screen.queryByText('Split the bill')).not.toBeInTheDocument();
    expect(screen.getByText('Final Total')).toBeInTheDocument();
  });

  it('cart flow with provider: Split the bill switcher appears and Cart tab returns to whole payment', async () => {
    renderCartPartial();
    expect(await screen.findByText('Split the bill')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cart' }));
    expect(await screen.findByText('Final Total')).toBeInTheDocument();
    // Going back to the whole-cart view keeps the pay buttons working normally
    expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeEnabled();
  });
});

// ------------------- P2: success toast on the split/partial paths -------------------

describe('PaymentModal split success toast (P2)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('partial cash success: toasts with the paid amount', async () => {
    renderCartPartial();
    fireEvent.click(await screen.findByRole('button', { name: 'Equal parts' }));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    expect(await screen.findByText(/Payment received · /)).toBeInTheDocument();
  });

  it('partial cash failure (false): NO toast — inner fall-through must not report success', async () => {
    renderCartPartial(undefined, vi.fn().mockResolvedValue(false));
    fireEvent.click(await screen.findByRole('button', { name: 'Equal parts' }));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeEnabled());
    expect(screen.queryByText(/Payment received/)).not.toBeInTheDocument();
  });

  it('table items-mode failure (null result): NO toast', async () => {
    renderSplit(undefined, vi.fn().mockResolvedValue(null));
    fireEvent.click(await screen.findByText(/big × 1/));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));

    await waitFor(() => expect(screen.getByRole('button', { name: /Pay with CASH/ })).toBeEnabled());
    expect(screen.queryByText(/Payment received/)).not.toBeInTheDocument();
  });
});

// ------------------- Idempotency-key stability (duplicate-charge guard) -------------------
// All split modes must route through the same per-intent key mechanism:
// identical intent after a failure → SAME key; changed intent/success → new key.

describe('PaymentModal idempotency-key stability (split modes)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('table items mode: failure retry of the identical intent reuses the SAME key', async () => {
    const onPayOrderItems = vi.fn().mockResolvedValue(null);
    renderSplit(undefined, onPayOrderItems);

    fireEvent.click(await screen.findByText(/big × 1/));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));
    await waitFor(() => expect(onPayOrderItems).toHaveBeenCalledTimes(1));
    const key1 = onPayOrderItems.mock.calls[0][1].idempotencyKey;

    // Selection preserved after failure → identical intent → same key
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));
    await waitFor(() => expect(onPayOrderItems).toHaveBeenCalledTimes(2));
    expect(onPayOrderItems.mock.calls[1][1].idempotencyKey).toBe(key1);
  });

  it('equal parts mode (cart partial): failure retry reuses the SAME key, success resets it', async () => {
    const onConfirmPartialPayment = vi.fn()
      .mockResolvedValueOnce(false)  // ambiguous failure
      .mockResolvedValueOnce(true);  // retry succeeds
    renderCartPartial(undefined, onConfirmPartialPayment);
    await switchTo('Equal parts');

    fireEvent.click(await screen.findByRole('button', { name: /Pay with CARD/ }));
    await waitFor(() => expect(onConfirmPartialPayment).toHaveBeenCalledTimes(1));
    const key1 = onConfirmPartialPayment.mock.calls[0][3];

    // Same parts intent → same key
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CARD/ }));
    await waitFor(() => expect(onConfirmPartialPayment).toHaveBeenCalledTimes(2));
    expect(onConfirmPartialPayment.mock.calls[1][3]).toBe(key1);

    // Definitive success → the NEXT part payment is a new intent (new key),
    // even though the remaining props are unchanged (success reset the ref).
    // Wait out the 600ms post-success double-tap lockout first.
    await act(async () => { await new Promise(r => setTimeout(r, 650)); });
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CARD/ }));
    await waitFor(() => expect(onConfirmPartialPayment).toHaveBeenCalledTimes(3));
    expect(onConfirmPartialPayment.mock.calls[2][3]).not.toBe(key1);
  });
});
