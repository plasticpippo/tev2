import { describe, it, expect } from 'vitest';
import { lineTotal, sumItemsTotal, deriveItemCoverage, deriveEqualPartsCoverage, subtractQuantities } from '../../utils/splitPayment';
import type { OrderItem } from '../../../shared/types';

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

describe('splitPayment math', () => {
  it('sums line totals in items mode', () => {
    const items = [mk('a', 10, 2), mk('b', 2.5)];
    expect(lineTotal(items[0])).toBe(20);
    expect(sumItemsTotal(items)).toBe(22.5);
  });

  it('empty selection sums to zero', () => {
    expect(sumItemsTotal([])).toBe(0);
  });

  it('derives whole-item largest-first coverage under an amount', () => {
    // 5.00 + 3.00 + 2.50; €8 covers 5.00 + 3.00 exactly (2.50 doesn't fit)
    const items = [mk('cheap', 2.5), mk('big', 5), mk('mid', 3)];
    const cov = deriveItemCoverage(items, 8);
    expect(cov.total).toBe(8);
    expect(cov.items.map(i => i.id).sort()).toEqual(['big', 'mid']);
    // €7.50: 5.00 fits, 3.00 would overflow (8 > 7.5), 2.50 fits exactly
    const cov2 = deriveItemCoverage(items, 7.5);
    expect(cov2.total).toBe(7.5);
    expect(cov2.items.map(i => i.id).sort()).toEqual(['big', 'cheap']);
  });

  it('skips items that do not fit and keeps the sum cent-exact under the amount', () => {
    // 5.10 + 5.10 = 10.20 overflows €10.15, so only one fits; 0.01 still fits
    const items = [mk('x', 5.1), mk('y', 5.1), mk('z', 0.01)];
    const cov = deriveItemCoverage(items, 10.15);
    expect(cov.total).toBe(5.11);
    expect(cov.items.map(i => i.id).sort()).toEqual(['x', 'z']);
  });

  it('covers everything when the amount equals or exceeds the total', () => {
    const items = [mk('a', 4), mk('b', 6)];
    expect(deriveItemCoverage(items, 10).total).toBe(10);
    expect(deriveItemCoverage(items, 100).total).toBe(10);
  });

  it('returns empty coverage for zero/negative/invalid amounts', () => {
    const items = [mk('a', 4)];
    expect(deriveItemCoverage(items, 0).items).toHaveLength(0);
    expect(deriveItemCoverage(items, -1).items).toHaveLength(0);
    expect(deriveItemCoverage(items, NaN).items).toHaveLength(0);
  });
});

describe('equal-parts coverage', () => {
  it('splits evenly divisible totals into exact parts', () => {
    // 30.00 / 3 = 10.00 per part; units 10,10,10 → each payment takes one
    const items = [mk('a', 10), mk('b', 10), mk('c', 10)];
    const cov = deriveEqualPartsCoverage(items, 3);
    expect(cov.total).toBe(10);
    // pay one part, remaining = 2 items → next part again 10
    const rest = subtractQuantities(items, cov.items);
    expect(rest).toHaveLength(2);
    expect(deriveEqualPartsCoverage(rest, 2).total).toBe(10);
    // last part takes everything left
    const rest2 = subtractQuantities(rest, deriveEqualPartsCoverage(rest, 2).items);
    expect(rest2).toHaveLength(1);
    expect(deriveEqualPartsCoverage(rest2, 1).total).toBe(10);
    expect(subtractQuantities(rest2, deriveEqualPartsCoverage(rest2, 1).items)).toHaveLength(0);
  });

  it('last part takes the rounding residue so parts sum to the total', () => {
    // 10.00 / 3 = 3.33(3) → part 1 & 2 ≈ 3.33 in units, last part = rest
    const items = [mk('a', 10)];
    const p1 = deriveEqualPartsCoverage(items, 3);
    const r1 = subtractQuantities(items, p1.items);
    const p2 = deriveEqualPartsCoverage(r1, 2);
    const r2 = subtractQuantities(r1, p2.items);
    const p3 = deriveEqualPartsCoverage(r2, 1);
    expect(p1.total + p2.total + p3.total).toBe(10);
  });

  it('splits a multi-quantity line per unit', () => {
    // 4 × 2.50 = 10.00; /2 = 5.00 → two units per payment
    const items = [mk('x', 2.5, 4)];
    const cov = deriveEqualPartsCoverage(items, 2);
    expect(cov.total).toBe(5);
    expect(cov.items).toHaveLength(2);
    expect(cov.items.every(i => i.quantity === 1)).toBe(true);
  });

  it('handles unequal prices staying under target per part', () => {
    // total 25 / 2 = 12.50: units 10 + 2 + 13 → part takes 10+2=12
    const items = [mk('ten', 10), mk('two', 2), mk('thirteen', 13)];
    const cov = deriveEqualPartsCoverage(items, 2);
    expect(cov.total).toBeLessThanOrEqual(12.5);
    const rest = subtractQuantities(items, cov.items);
    // last part takes all that's left
    expect(deriveEqualPartsCoverage(rest, 1).total).toBe(13);
  });

  it('rejects invalid part counts', () => {
    const items = [mk('a', 5)];
    expect(deriveEqualPartsCoverage(items, 0).items).toHaveLength(0);
    expect(deriveEqualPartsCoverage(items, -2).items).toHaveLength(0);
    expect(deriveEqualPartsCoverage(items, 1.5).items).toHaveLength(0);
  });
});

describe('subtractQuantities', () => {
  it('drops fully-paid lines and reduces multi-quantity lines per unit', () => {
    const items = [mk('a', 3, 2), mk('b', 1)];
    const rest = subtractQuantities(items, [{ ...items[0], quantity: 1 }]);
    expect(rest.map(i => [i.id, i.quantity])).toEqual([['a', 1], ['b', 1]]);
    const rest2 = subtractQuantities(items, [items[0], items[1]]);
    expect(rest2).toHaveLength(0);
  });

  it('keeps item fields intact on partial payment', () => {
    const items = [mk('a', 3, 2)];
    const rest = subtractQuantities(items, [{ ...items[0], quantity: 1 }]);
    expect(rest[0]).toMatchObject({ id: 'a', price: 3, variantId: 1, name: 'a' });
  });
});

describe('audit fixes F1/F2', () => {
  it('F1: zero-price lines cannot dead-end parts mode', () => {
    // audit repro: 2×10 + 2×0.00 in 3 parts previously stalled (total 0, Confirm disabled forever)
    const items = [mk('p', 10, 2), mk('z', 0, 2)];
    let rest = items;
    const totals: number[] = [];
    for (let guard = 0; rest.length > 0 && guard < 20; guard++) {
      const cov = deriveEqualPartsCoverage(rest, 3);
      totals.push(cov.total);
      expect(cov.items.length).toBeGreaterThan(0); // flow must never dead-end
      rest = subtractQuantities(rest, cov.items);
    }
    expect(rest).toHaveLength(0);
    expect(totals.reduce((a, b) => a + b, 0)).toBe(20); // free units add nothing
  });

  it('F1 guard: cheapest unit above target still pays one unit', () => {
    // 2×10 in 3 parts: share 6.67 < 10 → guard forces one unit per payment
    const items = [mk('a', 10, 2)];
    const cov = deriveEqualPartsCoverage(items, 3);
    expect(cov.total).toBe(10);
    expect(cov.items).toHaveLength(1);
  });

  it('F2: duplicate-id lines subtract sequentially, not per-line full', () => {
    const items = [mk('A', 5, 2), mk('A', 5, 2)];
    const rest = subtractQuantities(items, [{ ...items[0], quantity: 1 }]);
    expect(rest.reduce((n, i) => n + i.quantity, 0)).toBe(3); // was 1 before fix
  });
});
