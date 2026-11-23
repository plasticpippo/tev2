import { describe, it, expect } from 'vitest';
import { parseDecimalInput } from '../../utils/money';

// parseDecimalInput feeds every price/quantity input (ProductManagement,
// InventoryManagement, StockItemManagement, CostManagementPanel). These tests
// pin the locale-agnostic comma/thousands rule: the LAST separator in the
// string is the decimal separator; every earlier separator is a thousands
// separator and is stripped. '1,234' → 1.234 is intentional (Italian locale:
// a lone comma is a decimal; the old 1234 reading corrupted 3-decimal values
// like '2,345' → 2345).
describe('parseDecimalInput', () => {
  it('treats a lone comma as decimal separator', () => {
    expect(parseDecimalInput('2,50')).toBe(2.5);
    expect(parseDecimalInput('12,5')).toBe(12.5);
    expect(parseDecimalInput('1,234')).toBe(1.234);
  });

  it('keeps genuine 3-decimal values intact', () => {
    expect(parseDecimalInput('0,123')).toBe(0.123);
    expect(parseDecimalInput('2,345')).toBe(2.345);
  });

  it('treats dot-thousands + comma-decimal as Italian format', () => {
    expect(parseDecimalInput('1.234,56')).toBe(1234.56);
  });

  it('treats comma-thousands + dot-decimal as US format', () => {
    expect(parseDecimalInput('1,234.56')).toBe(1234.56);
  });

  it('strips all earlier separators, last comma is decimal', () => {
    expect(parseDecimalInput('1,234,567')).toBe(1234.567);
  });

  it('passes plain dot/no-separator input through', () => {
    expect(parseDecimalInput('1234.56')).toBe(1234.56);
    expect(parseDecimalInput('12.5')).toBe(12.5);
    expect(parseDecimalInput('1234')).toBe(1234);
  });

  it('returns NaN for empty string', () => {
    expect(parseDecimalInput('')).toBeNaN();
  });
});
