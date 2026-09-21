import { describe, it, expect } from 'vitest';
import { lineTotal, sumItemsTotal, deriveItemCoverage } from '../../utils/splitPayment';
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
