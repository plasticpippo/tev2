import { describe, it, expect } from 'vitest';
import { formatPercent } from '../../utils/formatting';
import '../i18n';

// Percentages must use the house comma decimal separator (findings B3/B9):
// toFixed alone would always emit a dot.
describe('formatPercent', () => {
  it('renders one decimal with a comma separator', () => {
    expect(formatPercent(-35.7)).toBe('-35,7%');
    expect(formatPercent(2.58)).toBe('2,6%');
  });

  it('accepts string decimals from the API and honours explicit precision', () => {
    expect(formatPercent('100', 2)).toBe('100,00%');
    expect(formatPercent('12.345')).toBe('12,3%');
  });

  it('falls back to zero for missing/invalid values', () => {
    expect(formatPercent(null)).toBe('0,0%');
    expect(formatPercent('abc')).toBe('0,0%');
  });
});
