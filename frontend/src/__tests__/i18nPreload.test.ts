import { describe, it, expect } from 'vitest';
import i18n, { i18nReady } from '../../src/i18n/index';

// Bug 031: the first render must not paint raw keys, so the gate
// (i18nReady, awaited by I18nLoader in index.tsx) has to preload the
// dashboard's namespaces — not just 'common'.
describe('i18n preload gate', () => {
  it('preloads common AND admin before i18nReady resolves', async () => {
    await i18nReady;
    expect(i18n.hasLoadedNamespace('common')).toBe(true);
    expect(i18n.hasLoadedNamespace('admin')).toBe(true);
    expect(i18n.t('navigation.dashboard', { ns: 'admin' })).toBe('Dashboard');
  });
});
