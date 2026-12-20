import { describe, it, expect } from 'vitest';
import { formatElapsed } from '../../utils/formatting';

// Elapsed humanizer shared by the floor-plan chips and the Conti tab cards
// (T10.1): raw minutes ('5371 min') were unreadable on the tab list.
describe('formatElapsed', () => {
  it('renders minutes under an hour as <n>m', () => {
    expect(formatElapsed(0)).toBe('0m');
    expect(formatElapsed(52)).toBe('52m');
  });

  it('renders hours with zero-padded minutes', () => {
    expect(formatElapsed(60)).toBe('1h 00m');
    expect(formatElapsed(245)).toBe('4h 05m');
  });

  it('renders days with an hour remainder', () => {
    expect(formatElapsed(1440)).toBe('1d 0h');
    expect(formatElapsed(5371)).toBe('3d 17h');
  });

  it('renders nothing without a value', () => {
    expect(formatElapsed(null)).toBe('');
    expect(formatElapsed(undefined)).toBe('');
  });
});
