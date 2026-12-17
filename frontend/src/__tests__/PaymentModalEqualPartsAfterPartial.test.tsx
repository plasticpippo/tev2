// RED2 regression: after ANY partial payment the equal-parts split must derive
// from the CURRENT remaining check lines — not the stale cart snapshot. The
// stale model posted already-paid lines back to POST /api/table-checks/:id/pay
// → 409 {"error":"Insufficient quantity…","code":"ITEM_QUANTITY"} and the
// equal-parts flow could never complete.
//
// Parent behavior replicated here (TableCheckContext.handlePayOrderItems):
// after each payment the refreshed check lands in activeTableCheck → the
// `tableOrder` prop; the cart `orderItems` prop is NEVER refreshed.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect, beforeAll } from 'vitest';
import { PaymentModal } from '../../components/PaymentModal';
import { ToastProvider } from '../../contexts/ToastContext';
import ToastContainer from '../../components/ToastContainer';
import type { OrderItem, TaxSettings } from '../../../shared/types';
import { formatCurrency } from '../../utils/formatting';

import i18n from '../i18n';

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

// 3 lines: 5.00 + 3.00 + 2.50 → outstanding €10.50
const orderItems = [mk('big', 5), mk('mid', 3), mk('cheap', 2.5)];

// Server truth: fully-paid lines are REMOVED from check.items (backend is
// correct — it rejects paying them again with 409 ITEM_QUANTITY).
const serverPay = (checkItems: OrderItem[], paid: OrderItem[]): OrderItem[] => {
  const paidIds = new Set(paid.map(i => i.id));
  return checkItems.filter(i => !paidIds.has(i.id));
};

const renderModal = (
  props: { orderItems: OrderItem[]; tableOrder: { checkId: string; items: OrderItem[] } },
  onPayOrderItems: React.ComponentProps<typeof PaymentModal>['onPayOrderItems']
) => {
  const tree = renderModalTree(props, onPayOrderItems);
  const utils = render(<ToastProvider>{tree}</ToastProvider>);
  return { rerender: (p: typeof props) => utils.rerender(<ToastProvider>{renderModalTree(p, onPayOrderItems)}</ToastProvider>) };
};

describe('PaymentModal equal-parts split after a partial payment (409 ITEM_QUANTITY regression)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('single-mode partial payment → equal parts posts only the genuinely-remaining lines', async () => {
    let checkItems = orderItems;
    const onPayOrderItems = vi.fn(async (_checkId: string, payload: { items: OrderItem[] }) => {
      checkItems = serverPay(checkItems, payload.items);
      return { id: 'c1', items: checkItems };
    });

    const { rerender } = renderModal({ orderItems, tableOrder: { checkId: 'c1', items: orderItems } }, onPayOrderItems);

    // 1. Pay ONE line via single mode (cheap, €2.50) — cash goes through the
    // amount-received step (T2b).
    fireEvent.click(await screen.findByRole('button', { name: 'Pay single items' }));
    fireEvent.click(screen.getByText(/1 × cheap/).closest('button')!);
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));
    fireEvent.change(await screen.findByLabelText('Amount Received'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay with CASH/ }));
    await waitFor(() => expect(onPayOrderItems).toHaveBeenCalledTimes(1));
    expect(onPayOrderItems.mock.calls[0][1].items.map((i: OrderItem) => i.id)).toEqual(['cheap']);

    // 2. Parent refreshes the CHECK only — the cart prop stays the stale 3-line
    // snapshot. The split model must follow tableOrder, not the cart.
    rerender({ orderItems, tableOrder: { checkId: 'c1', items: checkItems } });

    // Outstanding is the remaining €8.00 — NOT the stale €10.50.
    const outstandingEl = await screen.findByText('Still to pay');
    expect(outstandingEl.parentElement).toHaveTextContent(formatCurrency(8));

    // 3. Equal parts over the REMAINING lines: €8.00 / 2 parts → target €4.00
    // → part 1 covers only mid (cheapest-first, big doesn't fit).
    fireEvent.click(screen.getByRole('button', { name: 'Equal parts' }));
    expect(await screen.findByText(/Approx\. .*3,00.*2 left/)).toBeInTheDocument();

    // Post-payment hard lockout is 600ms — wait it out before the next payment.
    await new Promise(r => setTimeout(r, 650));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CASH/ }));
    fireEvent.change(await screen.findByLabelText('Amount Received'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay with CASH/ }));
    await waitFor(() => expect(onPayOrderItems).toHaveBeenCalledTimes(2));
    const partsPayload1 = onPayOrderItems.mock.calls[1][1].items.map((i: OrderItem) => i.id);
    // No 409-capable stale line: the already-paid 'cheap' is never re-posted.
    expect(partsPayload1).toEqual(['mid']);

    // 4. Last part takes everything left → the equal-parts flow COMPLETES.
    rerender({ orderItems, tableOrder: { checkId: 'c1', items: checkItems } });
    // Post-payment hard lockout is 600ms — wait it out before the next part.
    await new Promise(r => setTimeout(r, 650));
    fireEvent.click(await screen.findByRole('button', { name: /Pay with CARD/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm €5,00?' }));
    await waitFor(() => expect(onPayOrderItems).toHaveBeenCalledTimes(3));
    expect(onPayOrderItems.mock.calls[2][1].items.map((i: OrderItem) => i.id)).toEqual(['big']);

    // No line was ever paid twice (each posted id is unique across the session).
    const postedIds = onPayOrderItems.mock.calls.flatMap(c => c[1].items.map((i: OrderItem) => i.id));
    expect(new Set(postedIds).size).toBe(postedIds.length);

    // 5. Check fully paid → Done.
    rerender({ orderItems, tableOrder: { checkId: 'c1', items: [] } });
    expect(await screen.findByRole('button', { name: 'Done' })).toBeInTheDocument();
  });
});

// Helper kept outside renderModal so rerender gets a fresh tree (same shape).
function renderModalTree(
  props: { orderItems: OrderItem[]; tableOrder: { checkId: string; items: OrderItem[] } },
  onPayOrderItems: React.ComponentProps<typeof PaymentModal>['onPayOrderItems']
) {
  return (
    <>
      <PaymentModal
        onClose={vi.fn()}
        isOpen
        taxSettings={taxSettings}
        settings={null}
        orderItems={props.orderItems}
        tableOrder={props.tableOrder}
        onPayOrderItems={onPayOrderItems}
      />
      <ToastContainer />
    </>
  );
}
