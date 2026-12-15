import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LoginScreen } from '../../components/LoginScreen';
import { updatePersistedState } from '../../utils/persistState';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../services/userService', () => ({
  login: vi.fn(),
  unlock: vi.fn(),
  getTenantInfo: vi.fn().mockResolvedValue({ staffLoginMode: 'PASSWORD' }),
  getStaffList: vi.fn().mockResolvedValue([]),
  requestPasswordReset: vi.fn().mockResolvedValue({ ok: true }),
  resetPassword: vi.fn().mockResolvedValue({ ok: true }),
}));

// Persisted state is a mutable holder so tests can flip between a bound
// machine (default) and an unbound apex-domain machine.
const persist = vi.hoisted(() => ({
  state: { tenantSlug: 'alpha' as string | null, tenantName: 'Alpha Bar' as string | null },
}));

vi.mock('../../utils/persistState', () => ({
  loadPersistedState: () => persist.state,
  updatePersistedState: vi.fn((patch: Record<string, unknown>) => { persist.state = { ...persist.state, ...patch }; }),
}));

// LanguageSwitcher reads i18n.language directly — stub it (covered by its own test).
vi.mock('../../components/LanguageSwitcher', () => ({
  default: () => <div data-testid="language-switcher" />,
}));

// VKeyboardInput pulls openKeyboard from the provider; the inputs themselves
// stay real DOM <input>s so fireEvent.change works.
vi.mock('../../components/VirtualKeyboardContext', () => ({
  useVirtualKeyboard: () => ({ openKeyboard: vi.fn(), closeKeyboard: vi.fn() }),
}));

import * as userApi from '../../services/userService';

const renderScreen = () =>
  render(
    <LoginScreen onLogin={vi.fn()} assignedTillId={1} currentTillName="Till 1" />,
  );

const inputs = () => Array.from(document.querySelectorAll('input'));

beforeEach(() => {
  vi.clearAllMocks();
  persist.state = { tenantSlug: 'alpha', tenantName: 'Alpha Bar' };
  window.location.hash = '';
  vi.mocked(userApi.requestPasswordReset).mockResolvedValue({ ok: true });
  vi.mocked(userApi.resetPassword).mockResolvedValue({ ok: true });
});

afterEach(() => {
  window.location.hash = '';
});

describe('LoginScreen — forgot password', () => {
  it('renders the forgot form and posts the username', async () => {
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'login.forgotPassword' }));
    fireEvent.change(inputs()[0], { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: 'password.sendResetLink' }));

    await waitFor(() => {
      expect(userApi.requestPasswordReset).toHaveBeenCalledWith('alice');
    });
    // Same generic confirmation whatever the account state — no oracle.
    expect(await screen.findByText('password.resetEmailSent')).toBeInTheDocument();
  });

  it('shows the rate-limit message on 429', async () => {
    vi.mocked(userApi.requestPasswordReset).mockRejectedValue(
      Object.assign(new Error('rate limited'), { status: 429 }),
    );
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'login.forgotPassword' }));
    fireEvent.change(inputs()[0], { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: 'password.sendResetLink' }));
    expect(await screen.findByText('errors.tooManyAttempts')).toBeInTheDocument();
  });
});

describe('LoginScreen — password reset', () => {
  const openResetForm = () => {
    window.location.hash = '#reset=tok123';
    renderScreen();
  };

  it('opens via #reset=<token> with the token prefilled and completes successfully', async () => {
    openResetForm();
    expect(screen.getByDisplayValue('tok123')).toBeInTheDocument();

    const fields = inputs();
    fireEvent.change(fields[0], { target: { value: 'alice' } }); // username
    fireEvent.change(fields[2], { target: { value: 'NewPassword123!' } }); // new
    fireEvent.change(fields[3], { target: { value: 'NewPassword123!' } }); // confirm
    fireEvent.click(screen.getByRole('button', { name: 'password.reset' }));

    await waitFor(() => {
      expect(userApi.resetPassword).toHaveBeenCalledWith('alice', 'tok123', 'NewPassword123!');
    });
    expect(await screen.findByText('password.resetSuccess')).toBeInTheDocument();
    // Back to the login form.
    expect(screen.getByRole('button', { name: 'login.forgotPassword' })).toBeInTheDocument();
  });

  it('shows the invalid-token error on 401', async () => {
    vi.mocked(userApi.resetPassword).mockRejectedValue(
      Object.assign(new Error('bad token'), { status: 401 }),
    );
    openResetForm();
    const fields = inputs();
    fireEvent.change(fields[0], { target: { value: 'alice' } });
    fireEvent.change(fields[2], { target: { value: 'NewPassword123!' } });
    fireEvent.change(fields[3], { target: { value: 'NewPassword123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'password.reset' }));
    expect(await screen.findByText('errors.invalidResetToken')).toBeInTheDocument();
    // Stays on the reset form.
    expect(screen.getByRole('button', { name: 'password.reset' })).toBeInTheDocument();
  });

  it('blocks submission when the confirmation does not match', async () => {
    openResetForm();
    const fields = inputs();
    fireEvent.change(fields[0], { target: { value: 'alice' } });
    fireEvent.change(fields[2], { target: { value: 'NewPassword123!' } });
    fireEvent.change(fields[3], { target: { value: 'Different123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'password.reset' }));
    expect(await screen.findByText('password.mismatch')).toBeInTheDocument();
    expect(userApi.resetPassword).not.toHaveBeenCalled();
  });
});

describe('LoginScreen — forgot password from the unbound company login', () => {
  beforeEach(() => {
    // Apex-domain machine: no tenant bound.
    persist.state = { tenantSlug: null, tenantName: null };
  });

  it('shows the forgot link on the unbound owner-email surface', () => {
    renderScreen();
    expect(screen.getByRole('button', { name: 'login.forgotPassword' })).toBeInTheDocument();
    // The unbound company login is showing (neutral label, no i18n key yet),
    // not the bound staff login whose label renders as 'login.username'.
    expect(screen.getByText('Username or email')).toBeInTheDocument();
  });

  it('routes through company-bind: no fetch is fired without a slug', () => {
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'login.forgotPassword' }));
    // The inline bind step is on the forgot form: slug field next to username.
    expect(inputs().length).toBe(2);
    fireEvent.change(inputs()[0], { target: { value: 'alice' } });
    // No slug entered — submit is blocked, nothing is sent or bound.
    fireEvent.click(screen.getByRole('button', { name: 'password.sendResetLink' }));
    expect(userApi.requestPasswordReset).not.toHaveBeenCalled();
    expect(vi.mocked(updatePersistedState)).not.toHaveBeenCalled();
  });

  it('binds the company from the slug, then sends the reset request', async () => {
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'login.forgotPassword' }));
    fireEvent.change(inputs()[0], { target: { value: 'alice' } }); // username
    fireEvent.change(inputs()[1], { target: { value: 'alpha-cafe' } }); // slug
    fireEvent.click(screen.getByRole('button', { name: 'password.sendResetLink' }));

    await waitFor(() => {
      expect(updatePersistedState).toHaveBeenCalledWith({ tenantSlug: 'alpha-cafe', tenantName: 'alpha-cafe' });
      expect(userApi.requestPasswordReset).toHaveBeenCalledWith('alice');
    });
    expect(await screen.findByText('password.resetEmailSent')).toBeInTheDocument();
  });
});

describe('LoginScreen — forgot password stays direct on a bound machine', () => {
  it('fetches with no bind step and no slug field', async () => {
    // beforeEach left persist.state bound to alpha.
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'login.forgotPassword' }));
    expect(inputs().length).toBe(1); // username only — no slug prompt
    fireEvent.change(inputs()[0], { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: 'password.sendResetLink' }));
    await waitFor(() => {
      expect(userApi.requestPasswordReset).toHaveBeenCalledWith('alice');
    });
    expect(vi.mocked(updatePersistedState)).not.toHaveBeenCalled();
  });
});
