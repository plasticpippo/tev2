import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';

const changeLanguage = vi.fn();
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage },
  }),
}));

// The real src/i18n boots i18next; the switcher only needs the language list.
vi.mock('../../src/i18n', () => ({ supportedLanguages: ['en', 'it'] }));

describe('LanguageSwitcher', () => {
  beforeEach(() => {
    changeLanguage.mockClear();
  });

  const openMenu = () => {
    // Wrap in a clipping/stacking ancestor like the settings page does.
    const { container } = render(
      <div data-testid="clipper" style={{ overflow: 'hidden', position: 'relative' }}>
        <LanguageSwitcher />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'languageSwitcher.changeLanguage' }));
    return container;
  };

  it('renders the open menu as a portal on document.body, outside the clipping ancestor', () => {
    const container = openMenu();
    const menu = screen.getByRole('menu');
    // Proves the menu escapes any ancestor overflow/stacking chain by
    // construction: body-level fixed elements are hit-tested against the top
    // of the document, not through the settings scroll containers.
    expect(menu.parentElement).toBe(document.body);
    expect(container.contains(menu)).toBe(false);
    expect(within(menu).getByText('Italiano')).toBeInTheDocument();
  });

  it('switches language on item click and closes the menu', () => {
    openMenu();
    const menu = screen.getByRole('menu');
    fireEvent.click(within(menu).getByText('Italiano').closest('button') as HTMLButtonElement);
    expect(changeLanguage).toHaveBeenCalledWith('it');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on outside mousedown', () => {
    openMenu();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('toggles closed when the trigger is clicked again', () => {
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'languageSwitcher.changeLanguage' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
