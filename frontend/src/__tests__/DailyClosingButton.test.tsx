import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DailyClosingButton } from '../../components/DailyClosingButton';
import type { Settings } from '../../../shared/types';

// Same pattern as TillStatus.test.tsx: without initialised i18n resources
// t() returns the raw key; initReactI18next is stubbed because
// utils/formatting.ts imports the real i18n singleton.
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string, _opts?: unknown) => key }),
}));

const { addToastMock, createClosingMock } = vi.hoisted(() => ({
  addToastMock: vi.fn(),
  createClosingMock: vi.fn(),
}));

vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast: addToastMock, removeToast: vi.fn(), clearToasts: vi.fn() }),
}));

vi.mock('../../services/dailyClosingService', () => ({
  createDailyClosing: createClosingMock,
}));

const settings: Settings = {
  tax: { mode: 'inclusive' },
  businessDay: {
    autoStartTime: '06:00',
    businessDayEndHour: '06:00',
    lastManualClose: null,
    autoCloseEnabled: false,
  },
};

const renderButton = () =>
  render(<DailyClosingButton settings={settings} userId="u-1" userName="admin" />);

const confirmClosing = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'dailyClosing.closeCurrentBusinessDay' }));
  fireEvent.click(screen.getByRole('button', { name: 'dailyClosing.confirmButton' }));
  await waitFor(() => expect(createClosingMock).toHaveBeenCalled());
};

describe('DailyClosingButton error surfacing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  it('409 with details.existingClosedAt: localized already-closed toast, no alert, dialog closed', async () => {
    createClosingMock.mockRejectedValue(
      Object.assign(new Error('HTTP error! status: 409'), {
        details: { existingId: 5, existingClosedAt: '2026-12-21T10:00:00.000Z', reason: 'nothingToClose' },
      })
    );

    renderButton();
    await confirmClosing();

    await waitFor(() => expect(addToastMock).toHaveBeenCalledTimes(1));
    expect(addToastMock).toHaveBeenCalledWith('dailyClosing.alreadyClosed', 'error');
    expect(window.alert).not.toHaveBeenCalled();
    // Terminal failure: the confirm dialog must be gone, not left open.
    expect(screen.queryByText('dailyClosing.confirmTitle')).not.toBeInTheDocument();
  });

  it('generic error: generic message toast, no alert, dialog closed', async () => {
    createClosingMock.mockRejectedValue(new Error('boom'));

    renderButton();
    await confirmClosing();

    await waitFor(() => expect(addToastMock).toHaveBeenCalledTimes(1));
    expect(addToastMock).toHaveBeenCalledWith('dailyClosing.errorMessage', 'error');
    expect(window.alert).not.toHaveBeenCalled();
    expect(screen.queryByText('dailyClosing.confirmTitle')).not.toBeInTheDocument();
  });
});
