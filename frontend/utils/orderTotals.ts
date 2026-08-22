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
      // In inclusive mode, extract pre-tax price from unit price first
      // then multiply by quantity - this matches backend calculation
      // IMPORTANT: Round the pre-tax unit price to 2 decimal places before
      // multiplying by quantity to follow Italian VAT rounding rules (IVA)
      const preTaxUnitPrice = roundMoney(divideMoney(item.price, addMoney(1, taxRate)));
      const itemSubtotal = multiplyMoney(preTaxUnitPrice, item.quantity);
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
