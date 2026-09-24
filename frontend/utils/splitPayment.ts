import type { OrderItem } from '../../shared/types';
import { addMoney, multiplyMoney, divideMoney, isMoneyValid } from './money';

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

// Equal-parts split: which whole units to pay now so that this payment is
// ~ remaining/N, with the LAST payment always taking everything left (so the
// parts sum back to the exact outstanding and the backend's cent-exact
// sum(items) === amount validation always passes). Unit prices are treated as
// atomic — a unit is either fully in this payment or fully out.
export function deriveEqualPartsCoverage(items: OrderItem[], parts: number): { items: OrderItem[]; total: number } {
  if (!Number.isInteger(parts) || parts < 1) return { items: [], total: 0 };
  const units: OrderItem[] = [];
  for (const item of items) {
    for (let q = 0; q < item.quantity; q++) {
      units.push({ ...item, quantity: 1 });
    }
  }
  if (units.length === 0) return { items: [], total: 0 };
  // Sort cheapest-first so part boundaries land on cheap units (smaller
  // rounding residue), then re-merge to lines for the API (backend merges
  // quantities by id on validation and decrement).
  const sorted = units.sort((a, b) => a.price - b.price);
  const target = divideMoney(sumItemsTotal(items), parts);
  const coveredUnits: OrderItem[] = [];
  let total = 0;
  for (const unit of sorted) {
    if (total + unit.price <= target + 0.001) {
      coveredUnits.push(unit);
      total = addMoney(total, unit.price);
    }
  }
  // Last payment takes the rest — merge duplicates back into lines.
  return { items: coveredUnits, total };
}

// Subtract paid quantities from items (per-unit). Returns the still-unpaid
// lines; zero-quantity lines are dropped. Used to keep the unpaid rest in the
// cart after a partial payment.
export function subtractQuantities(items: OrderItem[], paid: OrderItem[]): OrderItem[] {
  const paidQty = new Map<string, number>();
  for (const p of paid) {
    paidQty.set(p.id, (paidQty.get(p.id) || 0) + p.quantity);
  }
  return items
    .map(item => ({ ...item, quantity: item.quantity - (paidQty.get(item.id) || 0) }))
    .filter(item => item.quantity > 0);
}
