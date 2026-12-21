import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Bug 007: a fresh browser (no stored preference) must land on the browser's
// language ('it*' -> 'it', otherwise 'en'), an explicitly stored 'i18nextLng'
// must win, and document.documentElement.lang must track i18n.language.
// The i18n module initializes its singleton at import time, so every case
// re-imports it fresh (vi.resetModules) after seeding the environment.

const stubNavigator = (lang: string | null) => {
  // jsdom exposes language/languages as prototype getters; an own property
  // (configurable so we can restore) shadows them.
  for (const prop of ['language', 'languages'] as const) {
    if (lang === null) {
      Reflect.deleteProperty(window.navigator, prop);
    } else {
      Object.defineProperty(window.navigator, prop, {
        value: prop === 'languages' ? [lang] : lang,
        configurable: true,
      });
    }
  }
};

// The detector's cache and window.localStorage can resolve to DIFFERENT store
// objects in the test env (node's experimental localStorage vs jsdom's), so
// every scenario clears and seeds both — otherwise a cached i18nextLng leaks
// into the next case.
const bothStorages = () => {
  const stores = [window.localStorage, (globalThis as any).localStorage].filter(Boolean);
  return {
    clear: () => stores.forEach(s => s.clear()),
    setItem: (k: string, v: string) => stores.forEach(s => s.setItem(k, v)),
  };
};

const freshI18n = async () => {
  vi.resetModules();
  const mod = await import('../../src/i18n/index');
  await mod.i18nReady;
  return mod.default;
};

describe('i18n cold-start language (bug 007)', () => {
  beforeEach(() => {
    bothStorages().clear();
  });

  afterEach(() => {
    stubNavigator(null);
    bothStorages().clear();
  });

  it('detects it from navigator.language it-IT when nothing is stored', async () => {
    stubNavigator('it-IT');
    const i18n = await freshI18n();
    expect(i18n.language).toBe('it');
  });

  it('stays en for navigator.language en-US when nothing is stored', async () => {
    stubNavigator('en-US');
    const i18n = await freshI18n();
    expect(i18n.language).toBe('en');
  });

  it('an explicitly stored i18nextLng wins over navigator', async () => {
    stubNavigator('it-IT');
    bothStorages().setItem('i18nextLng', 'en');
    const i18n = await freshI18n();
    expect(i18n.language).toBe('en');
  });
});

describe('documentElement.lang follows i18n (bug 007 / 040)', () => {
  beforeEach(() => {
    bothStorages().clear();
  });

  afterEach(() => {
    stubNavigator(null);
    bothStorages().clear();
  });

  it('is set at init and updated on languageChanged', async () => {
    stubNavigator('en-US');
    const i18n = await freshI18n();
    expect(document.documentElement.lang).toBe(i18n.language);
    await i18n.changeLanguage('it');
    expect(document.documentElement.lang).toBe('it');
    await i18n.changeLanguage('en');
    expect(document.documentElement.lang).toBe('en');
  });
});
