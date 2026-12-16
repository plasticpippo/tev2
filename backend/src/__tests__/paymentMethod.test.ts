import { canonicalPaymentMethod } from '../utils/transaction';

describe('canonicalPaymentMethod', () => {
  it('maps every casing of cash/card to one stored spelling', () => {
    expect(canonicalPaymentMethod('CASH')).toBe('Cash');
    expect(canonicalPaymentMethod(' cash ')).toBe('Cash');
    expect(canonicalPaymentMethod('Card')).toBe('Card');
    expect(canonicalPaymentMethod('card')).toBe('Card');
  });

  it('keeps unknown methods verbatim and defaults empties to Other', () => {
    expect(canonicalPaymentMethod('Voucher')).toBe('Voucher');
    expect(canonicalPaymentMethod('')).toBe('Other');
    expect(canonicalPaymentMethod(undefined)).toBe('Other');
    expect(canonicalPaymentMethod(42)).toBe('Other');
  });
});
