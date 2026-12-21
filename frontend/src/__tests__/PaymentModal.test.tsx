import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect, beforeAll } from 'vitest';
import { PaymentModal, quickCashAmounts } from '../../components/PaymentModal';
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

// The modal shows the admin-only discount section; tip is available to all.
vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({ currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'Admin', role: 'Admin' } }),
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
    render(
      <ToastProvider>
        <PaymentModal {...props} isOpen={isOpen} />
        <ToastContainer />
      </ToastProvider>
    );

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
    rerender(<ToastProvider><PaymentModal {...props} isOpen={false} /></ToastProvider>);
    expect(screen.queryByRole('button', { name: 'Increase tip' })).not.toBeInTheDocument();

    rerender(<ToastProvider><PaymentModal {...props} isOpen /></ToastProvider>);
    expect(screen.queryByText(formatCurrency(2))).not.toBeInTheDocument();
    expect(screen.queryByText(formatCurrency(1))).not.toBeInTheDocument();
    // Tip (stepper + totals row) is back to zero; the discount stepper (third
    // €0,00 in the old layout) only renders once the section is expanded
    expect(screen.getAllByText(formatCurrency(0))).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Discount', expanded: false }));
    expect(screen.getByPlaceholderText('Enter reason for discount...')).toHaveValue('');
  });

  it('discount quick-add buttons that would exceed the max are disabled', () => {
    renderModal(true);

    // Expand the admin discount section
    fireEvent.click(screen.getByRole('button', { name: 'Discount', expanded: false }));

    // Cart subtotal €20.00 → €50 exceeds the max: disabled with a hint
    expect(screen.getByRole('button', { name: 'Quick Add 50' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Quick Add 50' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Quick Add 10' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Quick Add 20' })).toBeEnabled();

    // After adding €10, only €10 of max remains → both 20 and 50 are over-max
    fireEvent.click(screen.getByRole('button', { name: 'Quick Add 10' }));
    expect(screen.getByRole('button', { name: 'Quick Add 20' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Quick Add 50' })).toBeDisabled();
  });

  it('on a small cart every quick-add amount exceeds the max: all disabled but visible', () => {
    render(
      <ToastProvider>
        <PaymentModal
          {...props}
          isOpen
          orderItems={[{ ...orderItems[0], price: 8, quantity: 1 }]}
        />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discount', expanded: false }));
    for (const amount of [10, 20, 50]) {
      const btn = screen.getByRole('button', { name: `Quick Add ${amount}` });
      expect(btn).toBeDisabled();
      expect(btn).toBeInTheDocument(); // kept visible, grayed out
    }
  });
});

// ------------------- P1: cash tendered step / change due -------------------

describe('quickCashAmounts', () => {
  it('returns the first covering note denominations, total first (contract example)', () => {
    expect(quickCashAmounts(5)).toEqual([5, 10, 20, 50]);
  });

  it('skips notes below the total and caps at four suggestions', () => {
    expect(quickCashAmounts(7.35)).toEqual([10, 20, 50, 100]);
    expect(quickCashAmounts(20)).toEqual([20, 50, 100, 200]);
  });

  it('above the largest note: rounds up to the next multiple of 50', () => {
    expect(quickCashAmounts(620)).toEqual([650]);
  });
});

describe('PaymentModal cash tendered step (P1)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  // 2 × €10, inclusive tax → total €20.00
  const renderCash = (overrides: Partial<React.ComponentProps<typeof PaymentModal>> = {}) => {
    const onConfirmPayment = vi.fn().mockResolvedValue(undefined);
    const utils = render(
      <ToastProvider>
        <PaymentModal {...props} isOpen onConfirmPayment={onConfirmPayment} {...overrides} />
        <ToastContainer />
      </ToastProvider>
    );
    return { onConfirmPayment, rerender: utils.rerender };
  };

  const openCashStep = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CASH' }));
    return await screen.findByLabelText('Amount Received');
  };

  it('exact tendered: no change due, confirm enabled, Enter confirms', async () => {
    const { onConfirmPayment } = renderCash();
    const input = await openCashStep();

    fireEvent.change(input, { target: { value: '20' } });
    expect(screen.getByText('No change due')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Pay with CASH' });
    expect(confirm).toBeEnabled();

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalled());
    expect(onConfirmPayment.mock.calls[0][0]).toBe('Cash');
  });

  it('over tendered: shows the exact change due (cent-exact)', async () => {
    renderCash();
    await openCashStep();

    // €19.99 tendered against €20.00 → hint, then €50 note → €30.00 change
    const input = screen.getByLabelText('Amount Received');
    fireEvent.change(input, { target: { value: '19.99' } });
    expect(screen.getByText(/Received less than/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay with CASH' })).toBeDisabled();

    fireEvent.change(input, { target: { value: '50' } });
    expect(screen.getByText('Change due')).toBeInTheDocument();
    expect(screen.getByText(formatCurrency(30))).toBeInTheDocument();
    expect(screen.queryByText(/Received less than/)).not.toBeInTheDocument();
  });

  it('insufficient tendered: confirm disabled with a visible why-hint', async () => {
    renderCash();
    const input = await openCashStep();

    fireEvent.change(input, { target: { value: '10.50' } });
    const confirm = screen.getByRole('button', { name: 'Pay with CASH' });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Received less than €20.00/);

    // Empty input is blocked too (nothing received yet)
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Pay with CASH' })).toBeDisabled();
  });

  it('quick-amount buttons fill the tendered input (total €20 → 20/50/100/200)', async () => {
    renderCash();
    await openCashStep();

    for (const a of [20, 50, 100, 200]) {
      expect(screen.getByRole('button', { name: `Amount Received ${a}` })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Amount Received 50' }));
    expect(screen.getByLabelText('Amount Received')).toHaveValue(50);
    expect(screen.getByText('Change due')).toBeInTheDocument();
  });

  it('CARD charges only on the second click: first press arms the exact amount (T2)', async () => {
    const { onConfirmPayment } = renderCash();
    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CARD' }));
    // First press: armed only — no charge, no tendered step, exact amount shown.
    expect(onConfirmPayment).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Amount Received')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Confirm €20,00?' })).toBeInTheDocument();
    // Second press commits the charge.
    fireEvent.click(screen.getByRole('button', { name: 'Confirm €20,00?' }));
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalled());
    expect(onConfirmPayment.mock.calls[0][0]).toBe('Card');
  });
});

// ------------------- P2: payment success toast -------------------

describe('PaymentModal success toast (P2)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  const renderToastModal = (onConfirmPayment = vi.fn().mockResolvedValue(undefined)) => {
    const utils = render(
      <ToastProvider>
        <PaymentModal {...props} isOpen onConfirmPayment={onConfirmPayment} />
        <ToastContainer />
      </ToastProvider>
    );
    return { onConfirmPayment, rerender: utils.rerender };
  };

  it('full cash: toasts with the amount when the parent closes the modal on success', async () => {
    const { onConfirmPayment, rerender } = renderToastModal();

    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CASH' }));
    const input = await screen.findByLabelText('Amount Received');
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pay with CASH' }));
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalled());

    // Parent closes the modal only when the payment truly succeeded.
    rerender(
      <ToastProvider>
        <PaymentModal {...props} isOpen={false} />
        <ToastContainer />
      </ToastProvider>
    );
    expect(await screen.findByText(/Payment received · €20.00/)).toBeInTheDocument();
  });

  it('full card: same success toast', async () => {
    const { onConfirmPayment, rerender } = renderToastModal();

    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CARD' }));
    // T2: the card charge is armed first; the second click commits.
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm €20,00?' }));
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalled());

    rerender(
      <ToastProvider>
        <PaymentModal {...props} isOpen={false} />
        <ToastContainer />
      </ToastProvider>
    );
    expect(await screen.findByText(/Payment received/)).toBeInTheDocument();
  });

  it('failed payment + manual close: NO success toast (inner fall-through rule)', async () => {
    const { onConfirmPayment } = renderToastModal();

    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CASH' }));
    const input = await screen.findByLabelText('Amount Received');
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pay with CASH' }));
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalled());

    // Failure: parent keeps the modal open; cashier dismisses it manually.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/Payment received/)).not.toBeInTheDocument();
  });
});

// ------------------- Idempotency-key stability (duplicate-charge guard) -------------------
// The key must be generated ONCE per payment intent: a retry of the identical
// intent after an ambiguous failure replays the SAME key (backend
// @@unique([tenantId, idempotencyKey]) absorbs the duplicate); a changed
// intent or a definitive success gets a fresh key.

describe('PaymentModal idempotency-key stability (plain cart flow)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  // Resolving undefined = the parent caught the network error and kept the
  // modal open (ambiguous failure from the modal's perspective).
  const renderIdemModal = (onConfirmPayment = vi.fn().mockResolvedValue(undefined)) => {
    const utils = render(
      <ToastProvider>
        <PaymentModal {...props} isOpen onConfirmPayment={onConfirmPayment} />
        <ToastContainer />
      </ToastProvider>
    );
    return { onConfirmPayment, rerender: utils.rerender };
  };

  // First attempt: open the cash step and enter the tendered amount...
  const openCashAndTender = async (tendered = '20') => {
    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CASH' }));
    const input = await screen.findByLabelText('Amount Received');
    fireEvent.change(input, { target: { value: tendered } });
  };
  // ...then confirm (the cash step stays open after an ambiguous failure).
  const confirm = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CASH' }));
  };
  const tender = (value: string) => {
    fireEvent.change(screen.getByLabelText('Amount Received'), { target: { value } });
  };

  it('retry after an ambiguous failure reuses the SAME idempotency key', async () => {
    const { onConfirmPayment } = renderIdemModal();

    await openCashAndTender();
    await confirm();
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalledTimes(1));
    const key1 = onConfirmPayment.mock.calls[0][4];

    // Same intent (same items/method/tip/amount) → same key
    await confirm();
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalledTimes(2));
    expect(onConfirmPayment.mock.calls[1][4]).toBe(key1);
  });

  it('after a successful payment an identical new payment gets a DIFFERENT key', async () => {
    const { onConfirmPayment, rerender } = renderIdemModal();

    await openCashAndTender();
    await confirm();
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalledTimes(1));
    const key1 = onConfirmPayment.mock.calls[0][4];

    // Definitive success: the parent closes the modal, then it reopens for
    // the next order with identical items — the key must NOT be replayed.
    rerender(<ToastProvider><PaymentModal {...props} isOpen={false} onConfirmPayment={onConfirmPayment} /></ToastProvider>);
    rerender(<ToastProvider><PaymentModal {...props} isOpen onConfirmPayment={onConfirmPayment} /></ToastProvider>);

    await openCashAndTender();
    await confirm();
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalledTimes(2));
    expect(onConfirmPayment.mock.calls[1][4]).toBeTruthy();
    expect(onConfirmPayment.mock.calls[1][4]).not.toBe(key1);
  });

  it('changing the tip between attempts produces a different key', async () => {
    const { onConfirmPayment } = renderIdemModal();

    await openCashAndTender();
    await confirm();
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalledTimes(1));
    const key1 = onConfirmPayment.mock.calls[0][4];

    // Intent changed (tip 0 → 1, total €20 → €21) → new key even though the
    // modal never closed; top the tendered amount up to cover the new total.
    fireEvent.click(screen.getByRole('button', { name: 'Increase tip' }));
    tender('30');
    await confirm();
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalledTimes(2));
    expect(onConfirmPayment.mock.calls[1][4]).not.toBe(key1);
  });
});

// ------------- 002 / 004 / 008: ESC close, exact amount, scrollable body -------------

describe('PaymentModal ESC, exact amount and scrollable body (bugs 002, 004, 008)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('ESC closes the idle payment modal (bug 002)', () => {
    const onClose = vi.fn();
    render(
      <ToastProvider>
        <PaymentModal {...props} isOpen onClose={onClose} />
        <ToastContainer />
      </ToastProvider>
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ESC does not close while a payment is in flight, then closes once released (bug 002)', async () => {
    let resolvePay!: () => void;
    const onConfirmPayment = vi.fn(
      () => new Promise<void>((resolve) => { resolvePay = resolve; })
    );
    const onClose = vi.fn();
    render(
      <ToastProvider>
        <PaymentModal {...props} isOpen onClose={onClose} onConfirmPayment={onConfirmPayment} />
        <ToastContainer />
      </ToastProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CASH' }));
    fireEvent.change(await screen.findByLabelText('Amount Received'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pay with CASH' }));
    await waitFor(() => expect(onConfirmPayment).toHaveBeenCalled());

    // Charge in flight: ESC is ignored, the modal stays mounted.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Amount Received')).toBeInTheDocument();

    // Ambiguous outcome the parent keeps open (isOpen never flips): once the
    // processing flag releases, ESC closes again.
    resolvePay();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pay with CASH' })).toBeEnabled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the exact-amount button fills the tendered input with the total (bug 008)', async () => {
    render(
      <ToastProvider>
        <PaymentModal {...props} isOpen />
        <ToastContainer />
      </ToastProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Pay with CASH' }));
    await screen.findByLabelText('Amount Received');
    fireEvent.click(screen.getByRole('button', { name: 'Exact amount' }));

    // 2 × €10 inclusive → exact tender = €20: no change, confirm enabled.
    expect(screen.getByLabelText('Amount Received')).toHaveValue(20);
    expect(screen.getByText('No change due')).toBeInTheDocument();
    expect(screen.queryByText('Change due')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay with CASH' })).toBeEnabled();
  });

  it('the modal body is the scrollable content area (bug 004)', async () => {
    render(
      <ToastProvider>
        <PaymentModal {...props} isOpen />
        <ToastContainer />
      </ToastProvider>
    );
    await screen.findByRole('button', { name: 'Pay with CASH' });

    const body = document.querySelector('.modal-scroll-content');
    expect(body).not.toBeNull();
    expect(body).toHaveClass('overflow-y-auto');
  });
});
