import type { OrderItem, TaxSettings } from '../../shared/types';
import { isMoneyValid, roundMoney, addMoney, subtractMoney, multiplyMoney, divideMoney } from './money';

export interface OrderTotals {
  subtotal: number;
  tax: number;
}

// Single source of truth for the subtotal/tax displayed in the payment modal
// and the values charged by the backend (PaymentContext sends the result to
// process-payment). Both callers must stay identical: a divergence means the
// customer is shown one total and charged another.
export function computeOrderTotals(orderItems: OrderItem[], taxSettings: TaxSettings): OrderTotals {
  let subtotal = 0;
  let tax = 0;

  // Filter out invalid items (Issue #24)
  const validItems = orderItems.filter(item =>
    item.price >= 0 && item.quantity > 0 && isMoneyValid(item.price) && isMoneyValid(item.quantity)
  );

  if (taxSettings.mode === 'none') {
    subtotal = validItems.reduce((sum, item) => addMoney(sum, multiplyMoney(item.price, item.quantity)), 0);
    return { subtotal, tax: 0 };
  }

  validItems.forEach(item => {
    // Validate effectiveTaxRate (Issue #8): items loaded from tabs/checks or a
    // stale session may carry NaN/undefined rates — treat them as 0, never as
    // "whole price is tax".
    const taxRate = isMoneyValid(item.effectiveTaxRate) && item.effectiveTaxRate >= 0 ? item.effectiveTaxRate : 0;

    const itemTotal = multiplyMoney(item.price, item.quantity);
    if (taxSettings.mode === 'inclusive') {
      // Per-LINE, matching backend computeLineTax (money.ts): round the line
      // total first (done by multiplyMoney), then extract the pre-tax base
      // from that LINE total. Per-unit rounding drifts by cents at higher
      // quantities and gets rejected by process-payment.
      // Divisor must be the raw 1 + taxRate (addMoney would round 5.5% to 1.06),
      // exactly like backend computeLineTax.
      const itemSubtotal = roundMoney(divideMoney(itemTotal, 1 + taxRate));
      subtotal = addMoney(subtotal, itemSubtotal);
      tax = addMoney(tax, subtractMoney(itemTotal, itemSubtotal));
    } else if (taxSettings.mode === 'exclusive') {
      // exclusive mode: tax is calculated on top of item price
      subtotal = addMoney(subtotal, itemTotal);
      tax = addMoney(tax, multiplyMoney(itemTotal, taxRate));
    } else {
      // 'none' mode - no tax, just add item total to subtotal
      subtotal = addMoney(subtotal, itemTotal);
    }
  });

  return { subtotal, tax };
}

// The PAYABLE amount before tip when an order-level discount applies, computed
// the way the backend stores it (Issue 5): each line is scaled by the discount
// factor, then VAT is recomputed on the DISCOUNTED base. Using
// subtotal + tax - discount instead would overstate the charge by
// discount × taxRate in exclusive mode — the modal must show what
// process-payment actually stores (subtotal + tax + tip === total).
export function computePaidTotals(orderItems: OrderItem[], taxSettings: TaxSettings, discount: number): number {
  const validItems = orderItems.filter(item =>
    item.price >= 0 && item.quantity > 0 && isMoneyValid(item.price) && isMoneyValid(item.quantity)
  );
  const linesTotal = validItems.reduce((sum, item) => addMoney(sum, multiplyMoney(item.price, item.quantity)), 0);
  // Same factor the backend computes: discount ≥ lines total → nothing owed.
  const factor = discount > 0 && linesTotal > 0 ? Math.max(0, 1 - discount / linesTotal) : 1;

  let paid = 0;
  validItems.forEach(item => {
    const taxRate = isMoneyValid(item.effectiveTaxRate) && item.effectiveTaxRate >= 0 ? item.effectiveTaxRate : 0;
    const paidLine = roundMoney(multiplyMoney(multiplyMoney(item.price, item.quantity), factor));
    // exclusive: tax sits ON TOP of the (scaled) line; inclusive/none: tax is
    // already inside the line total — matches receiptService.splitLineTax.
    paid = addMoney(paid, taxSettings.mode === 'exclusive' && taxRate > 0
      ? addMoney(paidLine, roundMoney(multiplyMoney(paidLine, taxRate)))
      : paidLine);
  });
  return paid;
}
