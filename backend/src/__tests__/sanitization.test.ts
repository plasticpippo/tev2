import {
  sanitizeName,
  SanitizationError,
} from '../utils/sanitization';

describe('sanitizeName — Unicode letters (item 3)', () => {
  it('accepts accented Latin names', () => {
    expect(sanitizeName('Caffè')).toBe('Caffè');
    expect(sanitizeName('Peroni 33cl')).toBe('Peroni 33cl');
  });

  it('accepts non-Latin scripts', () => {
    expect(sanitizeName('東京タワー')).toBe('東京タワー');
    expect(sanitizeName('Καφέ')).toBe('Καφέ');
  });

  it('still rejects markup and punctuation-only names', () => {
    // markup is stripped by DOMPurify (content kept), not rejected — assert the strip
    expect(sanitizeName('Peroni <b>x</b>')).toBe('Peroni x');
    expect(() => sanitizeName('Peroni §x')).toThrow(SanitizationError);
    expect(() => sanitizeName('')).toThrow(SanitizationError);
  });

  it('still allows hyphen, underscore, digits and spaces', () => {
    expect(sanitizeName('Sala_2 - Terrazzo')).toBe('Sala_2 - Terrazzo');
  });
});
