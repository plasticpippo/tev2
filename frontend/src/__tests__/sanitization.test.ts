import { describe, it, expect } from 'vitest';
import { escapeHtml, sanitizeHtml } from '../../utils/sanitization';

describe('escapeHtml', () => {
  it('neutralizes script tag injection', () => {
    const evil = '<script>alert("xss")</script>';
    const escaped = escapeHtml(evil);
    expect(escaped).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;&#x2F;script&gt;');
    // The escaped output must not contain any live HTML tag
    expect(escaped).not.toMatch(/<[a-zA-Z!/]/);
  });

  it('neutralizes img onerror handler injection', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const escaped = escapeHtml(evil);
    expect(escaped).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(escaped).not.toContain('<img');
  });

  it('escapes ampersand first so entities cannot be smuggled', () => {
    expect(escapeHtml('&lt;script&gt;')).toBe('&amp;lt;script&amp;gt;');
    expect(escapeHtml('a & b')).toBe('a &amp; b');
  });

  it('escapes quotes and forward slash (attribute contexts)', () => {
    expect(escapeHtml(`"'/`)).toBe('&quot;&#x27;&#x2F;');
  });

  it('leaves plain text untouched', () => {
    expect(escapeHtml('Caffè latte 4.50 €')).toBe('Caffè latte 4.50 €');
  });

  it('returns empty string for non-string input', () => {
    expect(escapeHtml(undefined as unknown as string)).toBe('');
    expect(escapeHtml(null as unknown as string)).toBe('');
    expect(escapeHtml(42 as unknown as string)).toBe('');
  });
});

describe('sanitizeHtml', () => {
  it('strips tags but keeps inner text', () => {
    expect(sanitizeHtml('<b>bold</b> plain')).toBe('bold plain');
  });

  it('strips script tags entirely (tag markup; inner text is out of scope)', () => {
    expect(sanitizeHtml('<script>alert(1)</script>ok')).toBe('alert(1)ok');
    // The stripped output contains no tag markup — pair with escapeHtml for display.
    expect(sanitizeHtml('<script>alert(1)</script>')).not.toMatch(/<[a-zA-Z!/]/);
  });
});
