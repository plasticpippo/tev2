import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { supportedLanguages, type SupportedLanguage } from '../src/i18n';

const languageNames: Record<SupportedLanguage, { name: string; flag: string }> = {
  en: { name: 'English', flag: 'EN' },
  it: { name: 'Italiano', flag: 'IT' },
};

const MENU_WIDTH = 144; // w-36

export const LanguageSwitcher: React.FC = () => {
  const { t, i18n } = useTranslation('common');
  // null = closed; otherwise fixed viewport coords for the open menu.
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const currentLanguage = i18n.language as SupportedLanguage;
  const currentLangInfo = languageNames[currentLanguage] || languageNames.en;

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMenuPos({
      top: rect.bottom + 8,
      left: Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8)),
    });
  };

  const changeLanguage = (lang: SupportedLanguage) => {
    i18n.changeLanguage(lang);
    setMenuPos(null);
  };

  // Close when clicking outside (button or portaled menu)
  useEffect(() => {
    if (menuPos === null) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setMenuPos(null);
    };
    const close = () => setMenuPos(null);
    document.addEventListener('mousedown', handleClickOutside);
    // Fixed positioning does not follow scrolling ancestors; close rather than drift.
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menuPos]);

  return (
    <>
      <button
        ref={buttonRef}
        onClick={() => (menuPos === null ? openMenu() : setMenuPos(null))}
        className="flex items-center gap-2 px-3 py-2 min-h-11 text-sm font-medium text-slate-300 hover:text-white bg-slate-700 hover:bg-slate-600 rounded-md transition-colors"
        aria-label={t('languageSwitcher.changeLanguage')}
        aria-expanded={menuPos !== null}
      >
        <span className="font-bold text-xs">{currentLangInfo.flag}</span>
        <svg
          className={`w-4 h-4 transition-transform ${menuPos !== null ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* Portal to document.body: hit-testing for the open menu must not be
          subject to ancestor overflow/stacking chains (the admin settings page
          nests scroll containers that made the inline menu unclickable while
          still painting it). A body-level fixed element is hit-tested against
          the top of the document, outside any ancestor clip. */}
      {menuPos !== null &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, width: MENU_WIDTH }}
            className="bg-slate-700 rounded-md shadow-lg border border-slate-600 overflow-hidden z-[60]"
          >
            {supportedLanguages.map((lang) => {
              const langInfo = languageNames[lang];
              const isActive = lang === currentLanguage;

              return (
                <button
                  key={lang}
                  role="menuitem"
                  onClick={() => changeLanguage(lang)}
                  className={`w-full flex items-center gap-3 px-4 py-2 min-h-11 text-sm text-left transition-colors ${
                    isActive
                      ? 'bg-amber-600 text-white'
                      : 'text-slate-300 hover:bg-slate-600 hover:text-white'
                  }`}
                >
                  <span className="font-bold text-xs w-6">{langInfo.flag}</span>
                  <span>{langInfo.name}</span>
                  {isActive && (
                    <svg className="w-4 h-4 ml-auto" fill="currentColor" viewBox="0 0 20 20">
                      <path
                        fillRule="evenodd"
                        d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                        clipRule="evenodd"
                      />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
};

export default LanguageSwitcher;
