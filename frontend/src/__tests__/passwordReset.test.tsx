import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LoginScreen } from '../../components/LoginScreen';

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
  window.location.hash = '';
  vi.mocked(userApi.requestPasswordReset).mockResolvedValue({ ok: true });
  vi.mocked(userApi.resetPassword).mockResolvedValue({ ok: true });
});

afterEach(() => {
  window.location.hash = '';
});

describe('LoginScreen — single-tenant staff login only', () => {
  it('renders no company login: no bound-company badge, no switch-company link, text identifier field', () => {
    renderScreen();
    expect(screen.getByText('login.usernameOrEmail')).toBeInTheDocument();
    expect(inputs()[0]).toHaveAttribute('type', 'text');
    expect(screen.queryByText('company.switch')).toBeNull();
    expect(screen.queryByText('company.bound')).toBeNull();
  });

  it('logs the user in straight from the password form — no company step', async () => {
    const user = { id: 'pub-1', username: 'alice', role: 'Admin' };
    vi.mocked(userApi.login).mockResolvedValue(user as any);
    const onLogin = vi.fn();
    render(<LoginScreen onLogin={onLogin} assignedTillId={1} currentTillName="Till 1" />);
    fireEvent.change(inputs()[0], { target: { value: 'alice' } });
    fireEvent.change(inputs()[1], { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'login.loginButton' }));
    await waitFor(() => {
      expect(userApi.login).toHaveBeenCalledWith('alice', 'secret');
      expect(onLogin).toHaveBeenCalledWith(user);
    });
  });

  // Till gating happens in MainPOSInterface (picker for every role); blocking
  // here used to show "login failed" after the token was already stored.
  it('passes a cashier through on an unassigned device — no false login error', async () => {
    const user = { id: 'pub-2', username: 'franco', role: 'Cashier' };
    vi.mocked(userApi.login).mockResolvedValue(user as any);
    const onLogin = vi.fn();
    render(<LoginScreen onLogin={onLogin} assignedTillId={null} currentTillName="Not Configured" />);
    fireEvent.change(inputs()[0], { target: { value: 'franco' } });
    fireEvent.change(inputs()[1], { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'login.loginButton' }));
    await waitFor(() => {
      expect(onLogin).toHaveBeenCalledWith(user);
    });
    expect(screen.queryByText('errors.tillNotConfigured')).toBeNull();
  });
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

  it('asks for the username only — no company slug field', async () => {
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'login.forgotPassword' }));
    expect(inputs().length).toBe(1);
    fireEvent.change(inputs()[0], { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: 'password.sendResetLink' }));
    await waitFor(() => {
      expect(userApi.requestPasswordReset).toHaveBeenCalledWith('alice');
    });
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
