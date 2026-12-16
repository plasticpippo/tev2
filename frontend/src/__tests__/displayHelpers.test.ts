import { describe, it, expect } from 'vitest';
import { tillLabelFromKey } from '../../utils/tillSummary';
import { normalizePaymentMethod, formatDateOnly, formatCurrency } from '../../utils/formatting';
import '../i18n';

describe('display helpers', () => {
  it('tillLabelFromKey recovers the till name from daily-closing summary keys', () => {
    expect(tillLabelFromKey('till_1_Main_Bar')).toBe('Main Bar');
    expect(tillLabelFromKey('Till till_2_Patio')).toBe('Patio');
    expect(tillLabelFromKey('unknown-key')).toBe('unknown-key');
  });

  it('normalizePaymentMethod folds stored casings into one label', () => {
    expect(normalizePaymentMethod('CASH')).toBe('Cash');
    expect(normalizePaymentMethod('card')).toBe('Card');
    expect(normalizePaymentMethod(null)).toBe('Other');
    expect(normalizePaymentMethod('Voucher')).toBe('Voucher');
  });

  it('formatDateOnly renders dd/mm/yyyy', () => {
    expect(formatDateOnly('2026-04-20T00:00:00')).toBe('20/04/2026');
  });

  it('formatCurrency uses comma decimals and puts the minus before the symbol', () => {
    expect(formatCurrency(-10)).toBe('-€10,00');
    expect(formatCurrency('12.5')).toBe('€12,50');
    expect(formatCurrency(Number.NaN)).toBe('€0,00');
  });
});
