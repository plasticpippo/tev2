import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import { SettingsView } from '../../components/admin/views/SettingsView';
import { GeneralSettingsView } from '../../components/admin/views/GeneralSettingsView';
import type { BusinessSettings } from '../../../shared/types';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));

// LanguageSwitcher boots a menu portal on click; not exercised here, but the
// real src/i18n import must not boot inside the test.
vi.mock('../../components/LanguageSettings', () => ({
  LanguageSettings: () => <div data-testid="language-settings-stub" />,
}));

const business = { name: 'Orig' } as BusinessSettings;

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/settings/general']}>
      <Routes>
        <Route path="/settings" element={<SettingsView />}>
          <Route
            path="general"
            element={
              <GeneralSettingsView
                business={business}
                onBusinessInfoUpdate={vi.fn()}
                onFeaturesUpdate={vi.fn()}
              />
            }
          />
          <Route path="tax" element={<div data-testid="tax-page" />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );

describe('Settings unsaved-changes guard', () => {
  it('navigates freely when the business form is clean', () => {
    renderPage();
    fireEvent.click(screen.getByText('settings.tabs.tax'));
    expect(screen.getByTestId('tax-page')).toBeInTheDocument();
    expect(screen.queryByText('settings.unsavedChangesWarning')).toBeNull();
  });

  it('warns with a modal and only navigates after confirm when dirty', () => {
    renderPage();
    const nameInput = screen.getByDisplayValue('Orig');
    fireEvent.change(nameInput, { target: { value: 'Changed' } });

    fireEvent.click(screen.getByText('settings.tabs.tax'));
    // Navigation is blocked, guard modal is shown
    expect(screen.queryByTestId('tax-page')).toBeNull();
    expect(screen.getByText('settings.unsavedChangesWarning')).toBeInTheDocument();

    // Confirm -> dirty flag cleared, navigation proceeds
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(screen.getByTestId('tax-page')).toBeInTheDocument();
    expect(screen.queryByText('settings.unsavedChangesWarning')).toBeNull();
  });

  it('stays on the section when the guard is cancelled', () => {
    renderPage();
    fireEvent.change(screen.getByDisplayValue('Orig'), { target: { value: 'Changed' } });
    fireEvent.click(screen.getByText('settings.tabs.tax'));
    fireEvent.click(screen.getByRole('button', { name: 'buttons.cancel' }));
    expect(screen.queryByTestId('tax-page')).toBeNull();
    expect(screen.getByDisplayValue('Changed')).toBeInTheDocument();
  });

  it('clears the dirty flag after a successful save', async () => {
    renderPage();
    fireEvent.change(screen.getByDisplayValue('Orig'), { target: { value: 'Changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.businessInfo.save' }));
    // The save awaits the real PUT; the dirty flag clears only once it resolves.
    await screen.findByText('settings.businessInfo.saveSuccess');
    fireEvent.click(screen.getByText('settings.tabs.tax'));
    expect(screen.getByTestId('tax-page')).toBeInTheDocument();
    expect(screen.queryByText('settings.unsavedChangesWarning')).toBeNull();
  });
});
