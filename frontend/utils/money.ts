import currency from 'currency.js';
import { getLocale } from './formatting';

/**
 * Parses user numeric input, accepting ',' as decimal separator (e.g. '2,50').
 * Comma/thousands rule (locale-agnostic): the LAST separator in the string is
 * the decimal separator; every earlier separator is a thousands separator and
 * is stripped ('2,50' → 2.5, '1.234,56' → 1234.56, '1,234.56' → 1234.56,
 * '0,123' → 0.123, '1,234' → 1.234, '1,234,567' → 1234.567). '' → NaN.
 * Note: '1,234' → 1.234 (decimal), not 1234 (US thousands) — the app's primary
 * locale is Italian, where a lone comma is a decimal; the 1234 reading
 * corrupted genuine 3-decimal values like '2,345'.
 */
export function parseDecimalInput(s: string): number {
  const str = String(s);
  if (str === '') return NaN;
  const lastComma = str.lastIndexOf(',');
  const lastDot = str.lastIndexOf('.');
  const lastSep = Math.max(lastComma, lastDot);
  if (lastSep === -1) return Number(str);
  const intPart = str.slice(0, lastSep).replace(/[.,]/g, '');
  return Number(intPart + '.' + str.slice(lastSep + 1));
}

/**
 * Validates if a value is a valid monetary number
 */
export function isMoneyValid(value: unknown): boolean {
  return typeof value === 'number' && !isNaN(value) && isFinite(value);
}

/**
 * Rounds to 2 decimal places
 */
export function roundMoney(value: number): number {
  if (!isMoneyValid(value)) return 0;
  return currency(value).value;
}

/**
 * Adds two monetary values safely (avoids floating-point errors)
 */
export function addMoney(a: number, b: number): number {
  if (!isMoneyValid(a) || !isMoneyValid(b)) return 0;
  return currency(a).add(b).value;
}

/**
 * Subtracts two monetary values safely
 */
export function subtractMoney(a: number, b: number): number {
  if (!isMoneyValid(a) || !isMoneyValid(b)) return 0;
  return currency(a).subtract(b).value;
}

/**
 * Multiplies monetary value by a factor
 */
export function multiplyMoney(value: number, multiplier: number): number {
  if (!isMoneyValid(value) || !isMoneyValid(multiplier)) return 0;
  return currency(value).multiply(multiplier).value;
}

/**
 * Divides monetary value by a divisor
 */
export function divideMoney(value: number, divisor: number): number {
  if (!isMoneyValid(value) || !isMoneyValid(divisor) || divisor === 0) return 0;
  return currency(value).divide(divisor).value;
}

/**
 * Round a number to specified decimal places (default 6) for cost calculations
 */
export function roundCost(value: number, precision: number = 6): number {
  if (!isMoneyValid(value)) return 0;
  const factor = Math.pow(10, precision);
  return Math.round(value * factor) / factor;
}

/**
 * Formats a number as currency string
 */
export function formatMoney(value: number, locale: string = getLocale(), currencyCode: string = 'EUR'): string {
  if (!isMoneyValid(value)) return '€0.00';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: currencyCode,
  }).format(value);
}

/**
 * Distributes money into equal parts (for split payments)
 */
export function distributeMoney(value: number, parts: number): number[] {
  if (!isMoneyValid(value) || parts <= 0) return [];
  return currency(value).distribute(parts).map(c => c.value);
}

/**
 * Safe getter for nested object properties with default value
 */
export function getSafe<T>(obj: unknown, path: string, defaultValue: T): T {
  if (!obj || typeof obj !== 'object') return defaultValue;
  
  const keys = path.split('.');
  let current: unknown = obj;
  
  for (const key of keys) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return defaultValue;
    }
    current = (current as Record<string, unknown>)[key];
  }
  
  return current !== undefined && current !== null ? (current as T) : defaultValue;
}
