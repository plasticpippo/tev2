import { describe, it, expect } from 'vitest';
import { NAV_SECTIONS } from '../../components/admin/navConfig';
import enAdmin from '../../public/locales/en/admin.json';
import itAdmin from '../../public/locales/it/admin.json';

const hasKey = (obj: unknown, dottedPath: string): boolean => {
  return dottedPath.split('.').reduce<unknown>((acc, part) => {
    if (acc && typeof acc === 'object' && part in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[part];
    }
    return undefined;
  }, obj) !== undefined;
};

describe('navConfig', () => {
  it('defines exactly 8 sections with 15 total destinations', () => {
    expect(NAV_SECTIONS).toHaveLength(8);
    const itemCount = NAV_SECTIONS.reduce((sum, section) => sum + section.items.length, 0);
    expect(itemCount).toBe(15);
  });

  it('has unique paths across all sections', () => {
    const paths = NAV_SECTIONS.flatMap((section) => section.items.map((item) => item.path));
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('has every section label translated in en and it', () => {
    for (const section of NAV_SECTIONS) {
      expect(hasKey(enAdmin, section.labelKey), `en missing ${section.labelKey}`).toBe(true);
      expect(hasKey(itAdmin, section.labelKey), `it missing ${section.labelKey}`).toBe(true);
    }
  });

  it('has every item label translated in en and it', () => {
    for (const section of NAV_SECTIONS) {
      for (const item of section.items) {
        expect(hasKey(enAdmin, item.labelKey), `en missing ${item.labelKey}`).toBe(true);
        expect(hasKey(itAdmin, item.labelKey), `it missing ${item.labelKey}`).toBe(true);
      }
    }
  });

  it('every item declares an icon component', () => {
    for (const section of NAV_SECTIONS) {
      for (const item of section.items) {
        expect(typeof item.icon).toBe('function');
      }
    }
  });
});
