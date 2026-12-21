/**
 * Bug 032: req.t must translate in the REQUEST's language (Accept-Language
 * header), not the global i18n instance (which stays on the EN fallback).
 * Follows templateEngine.test.ts's initI18n pattern.
 */
import { initI18n, perRequestI18n, resolveLanguage } from '../i18n';

const runMiddleware = (acceptLanguage?: string) => {
  const req: any = { headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {} };
  const next = jest.fn();
  perRequestI18n(req, {} as any, next);
  expect(next).toHaveBeenCalledTimes(1);
  return req;
};

describe('per-request i18n language (bug 032)', () => {
  beforeAll(async () => {
    await initI18n();
  });

  it('Accept-Language it-IT -> Italian error message through req.t', () => {
    const req = runMiddleware('it-IT,it;q=0.9');
    expect(req.t('errors:validation.duplicate')).toBe('Questo valore esiste già');
  });

  it('no Accept-Language -> English fallback', () => {
    const req = runMiddleware();
    expect(req.t('errors:validation.duplicate')).toBe('This value already exists');
  });

  it('concurrent requests keep independent languages (no global mutation)', () => {
    const itReq = runMiddleware('it-IT');
    const enReq = runMiddleware('en-US');
    expect(itReq.t('errors:validation.duplicate')).toBe('Questo valore esiste già');
    expect(enReq.t('errors:validation.duplicate')).toBe('This value already exists');
    expect(itReq.t('errors:validation.duplicate')).toBe('Questo valore esiste già');
  });

  it('resolveLanguage maps the language prefix only and falls back', () => {
    expect(resolveLanguage('it-IT,it;q=0.9')).toBe('it');
    expect(resolveLanguage('en-US')).toBe('en');
    expect(resolveLanguage('fr-FR')).toBe('en');
    expect(resolveLanguage(undefined)).toBe('en');
  });
});
