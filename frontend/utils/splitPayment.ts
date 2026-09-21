import type { OrderItem } from '../../shared/types';
import { addMoney, multiplyMoney, isMoneyValid } from './money';

// Split-payment math shared by PaymentModal's table-order mode. All money
// goes through utils/money (currency.js) so the posted amounts match the
// backend's cent-exact sum(items) === amount validation.

// Gross line total (price × qty) — what a payment for the line charges.
export function lineTotal(item: OrderItem): number {
  return multiplyMoney(item.price, item.quantity);
}

export function sumItemsTotal(items: OrderItem[]): number {
  return items.reduce((sum, i) => addMoney(sum, lineTotal(i)), 0);
}

// Coverage for a custom amount: whole lines, largest line total first, greedily
// included while it still fits under the amount. The payable amount snaps to
// the covered sum (the backend rejects sums that don't match cent-exact).
// ponytail: whole LINES only (a 2× line pays as one); per-unit split if staff asks.
export function deriveItemCoverage(items: OrderItem[], amount: number): { items: OrderItem[]; total: number } {
  if (!isMoneyValid(amount) || amount <= 0) return { items: [], total: 0 };
  const sorted = [...items].sort((a, b) => lineTotal(b) - lineTotal(a));
  const covered: OrderItem[] = [];
  let total = 0;
  for (const item of sorted) {
    const lt = lineTotal(item);
    if (addMoney(total, lt) <= amount) {
      covered.push(item);
      total = addMoney(total, lt);
    }
  }
  return { items: covered, total };
}
