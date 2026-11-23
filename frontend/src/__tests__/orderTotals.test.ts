import { describe, it, expect } from 'vitest';
import { computeOrderTotals, computePaidTotals } from '../../utils/orderTotals';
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
    // Pre-tax base extracted from the LINE total: 10 / 1.22 = 8.20, tax 1.80
    expect(subtotal).toBe(8.2);
    expect(tax).toBe(1.8);
  });

  it('inclusive per-line: €4.50 × 5 @ 5.5% → 21.33 subtotal (backend computeLineTax parity)', () => {
    const { subtotal, tax } = computeOrderTotals(
      [mkItem({ price: 4.5, quantity: 5, effectiveTaxRate: 0.055 })],
      inclusive
    );
    // Backend: round(22.50 / 1.055) = 21.33 — per-unit rounding gives 21.35
    // and process-payment rejects the charge (SUBTOTAL_MISMATCH).
    expect(subtotal).toBe(21.33);
    expect(tax).toBe(1.17);
  });

  it('inclusive per-line: €50 × 8 @ 22% → 327.87 subtotal (drift grows with quantity)', () => {
    const { subtotal, tax } = computeOrderTotals(
      [mkItem({ price: 50, quantity: 8, effectiveTaxRate: 0.22 })],
      inclusive
    );
    // Backend: round(400 / 1.22) = 327.87 — per-unit rounding gives 327.90.
    expect(subtotal).toBe(327.87);
    expect(tax).toBe(72.13);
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

// computePaidTotals must mirror the backend's stored total exactly:
// paidSubtotal + paidTax (discount scales each line BEFORE tax), so the modal
// total equals what process-payment stores for every tax mode.
describe('computePaidTotals', () => {
  it('exclusive: 3×10 @22% with €1 discount → 35.40 (29.01 + 6.39), not 35.60', () => {
    const items = [mkItem({ id: 'a' }), mkItem({ id: 'b' }), mkItem({ id: 'c' })];
    expect(computePaidTotals(items, exclusive, 1)).toBe(35.4);
  });

  it('inclusive: same scenario → 29.01, matching paidSubtotal + paidTax', () => {
    const items = [mkItem({ id: 'a' }), mkItem({ id: 'b' }), mkItem({ id: 'c' })];
    expect(computePaidTotals(items, inclusive, 1)).toBe(29.01);
  });

  it('exclusive, no discount: 3×10 @22% → 36.60 (line sum + tax), not the pre-tax 30', () => {
    const items = [mkItem({ id: 'a', quantity: 3 })];
    expect(computePaidTotals(items, exclusive, 0)).toBe(36.6);
  });

  it('inclusive/none, no discount: returns the undiscounted line sum', () => {
    const items = [mkItem({ id: 'a', quantity: 3 })];
    expect(computePaidTotals(items, inclusive, 0)).toBe(30);
    expect(computePaidTotals(items, none, 0)).toBe(30);
  });

  it('a discount covering the lines pays nothing (tip added on top by the modal)', () => {
    const items = [mkItem({ id: 'a' })];
    expect(computePaidTotals(items, exclusive, 10)).toBe(0);
  });
});
