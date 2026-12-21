/**
 * Bug 034: sanitizeName/validateRoomName/validateTableName accept accented
 * Italian names (Unicode letters) and SanitizationError messages come out
 * localized (IT) instead of hardcoded English. Init mirrors i18nPreload.test.ts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import i18n, { i18nReady } from '../../src/i18n/index';
import { sanitizeName, sanitizeString, SanitizationError } from '../../utils/sanitization';
import { validateRoomName, validateTableName } from '../../utils/validation';

describe('sanitization i18n + unicode names (bug 034)', () => {
  beforeAll(async () => {
    await i18nReady;
    await i18n.changeLanguage('it');
  });

  it('accepts accented Italian names', () => {
    expect(sanitizeName('Tavolo 4')).toBe('Tavolo 4');
    expect(sanitizeName('Tàvolo Verà èÈé')).toBe('Tàvolo Verà èÈé');
    expect(validateTableName('Tàvolo 4')).toBeNull();
    expect(validateRoomName('Sala Verà')).toBeNull();
  });

  it('throws the IT invalid-characters message', () => {
    expect(() => sanitizeName('Tàvolo!')).toThrow(i18n.t('validation.nameInvalidChars'));
  });

  it('throws the IT overlong-input message', () => {
    const msg = i18n.t('validation.inputTooLong', { max: 100 });
    expect(() => sanitizeString('x'.repeat(101), 100)).toThrow(SanitizationError);
    expect(() => sanitizeString('x'.repeat(101), 100)).toThrow(msg);
  });

  it('throws the IT empty-name message', () => {
    expect(() => sanitizeName('')).toThrow(i18n.t('validation.nameTooShort'));
  });
});
