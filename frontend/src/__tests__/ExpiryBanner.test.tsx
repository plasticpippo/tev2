import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ExpiryBanner } from '../../components/ExpiryBanner';

// t() mock appends the interpolated count so assertions can check the
// {{count}} binding without booting real i18next.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count != null ? `${key} [${opts.count}]` : key,
  }),
}));

vi.mock('../../utils/persistState', () => ({
  loadPersistedState: () => ({ tenantAccessUntil: (globalThis as any).__accessUntil ?? null }),
}));

const DAY = 86_400_000;
const setAccessUntil = (daysAhead: number) => {
  (globalThis as any).__accessUntil = new Date(Date.now() + daysAhead * DAY).toISOString();
};

describe('ExpiryBanner', () => {
  beforeEach(() => {
    (globalThis as any).__accessUntil = null;
  });

  it('shows for admin when daysLeft is within 7', () => {
    setAccessUntil(3);
    render(<ExpiryBanner role="Admin" />);
    const alert = screen.getByRole('alert');
    expect(alert).toBeInTheDocument();
    // i18next {{count}} binding (double-brace interpolation only).
    expect(alert.textContent).toContain('expiryBanner.expiresIn');
    expect(alert.textContent).toContain('[3]');
  });

  it('shows at the boundary: exactly 7 days left', () => {
    setAccessUntil(7);
    render(<ExpiryBanner role="Admin" />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('hidden for staff roles', () => {
    setAccessUntil(3);
    render(<ExpiryBanner role="Cashier" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hidden when more than 7 days remain', () => {
    setAccessUntil(8);
    render(<ExpiryBanner role="Admin" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hidden when the window already expired', () => {
    (globalThis as any).__accessUntil = new Date(Date.now() - DAY).toISOString();
    render(<ExpiryBanner role="Admin" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hidden when no accessUntil (null / old envelope)', () => {
    render(<ExpiryBanner role="Admin" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('dismiss hides the banner for the session', () => {
    setAccessUntil(3);
    render(<ExpiryBanner role="Admin" />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'expiryBanner.dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
