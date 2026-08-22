import { describe, it, expect } from 'vitest';
import { computeOrderTotals } from '../../utils/orderTotals';
import type { OrderItem, TaxSettings } from '../../../shared/types';

const mkItem = (overrides: Partial<OrderItem> = {}): OrderItem => ({
  id: 'item-1',
  variantId: 1,
  productId: 1,
  name: 'Test item',
  price: 10,
  quantity: 1,
  effectiveTaxRate: 0.22,
  taxRateId: null,
  taxRateName: 'Standard',
  taxRatePercent: 22,
  ...overrides,
});

const inclusive: TaxSettings = { mode: 'inclusive' };
const exclusive: TaxSettings = { mode: 'exclusive' };
const none: TaxSettings = { mode: 'none' };

// computeOrderTotals is the single computation shared by the payment modal
// display and the values PaymentContext charges via process-payment — these
// tests pin the exact behaviours whose divergence caused bug 1.2 (modal total
// different from the charged total).
describe('computeOrderTotals', () => {
  it('splits the gross price into subtotal and tax in inclusive mode', () => {
    const { subtotal, tax } = computeOrderTotals([mkItem({ price: 10, quantity: 1 })], inclusive);
    // Pre-tax unit price rounded to 2 decimals: 10 / 1.22 = 8.20, tax 1.80
    expect(subtotal).toBe(8.2);
    expect(tax).toBe(1.8);
  });

  it('computes tax on top of the subtotal in exclusive mode', () => {
    const { subtotal, tax } = computeOrderTotals([mkItem({ price: 10, quantity: 2 })], exclusive);
    expect(subtotal).toBe(20);
    expect(tax).toBe(4.4);
  });

  it('returns the gross sum with zero tax in none mode', () => {
    const { subtotal, tax } = computeOrderTotals([mkItem({ price: 5.5, quantity: 2 })], none);
    expect(subtotal).toBe(11);
    expect(tax).toBe(0);
  });

  it('treats a NaN effectiveTaxRate as 0 instead of zeroing the subtotal (bug 1.2)', () => {
    // Items loaded from tabs/checks can carry NaN rates. The old
    // PaymentContext math did 1 + NaN → NaN → subtotal 0 and counted the
    // whole gross as tax, charging a different total than the modal showed.
    const { subtotal, tax } = computeOrderTotals([mkItem({ effectiveTaxRate: NaN })], inclusive);
    expect(subtotal).toBe(10);
    expect(tax).toBe(0);
  });

  it('clamps a negative effectiveTaxRate to 0', () => {
    const { subtotal, tax } = computeOrderTotals([mkItem({ effectiveTaxRate: -0.1 })], inclusive);
    expect(subtotal).toBe(10);
    expect(tax).toBe(0);
  });

  it('excludes invalid items (negative price, non-positive quantity, NaN price)', () => {
    const { subtotal, tax } = computeOrderTotals(
      [
        mkItem({ id: 'valid', price: 10, quantity: 1 }),
        mkItem({ id: 'negative-price', price: -5, quantity: 1 }),
        mkItem({ id: 'zero-qty', price: 5, quantity: 0 }),
        mkItem({ id: 'nan-price', price: NaN, quantity: 1 }),
      ],
      inclusive
    );
    expect(subtotal).toBe(8.2);
    expect(tax).toBe(1.8);
  });
});
