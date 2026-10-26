import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import TenantConsole from '../platform/TenantConsole';
import App from '../platform/App';
import { ToastProvider } from '../../contexts/ToastContext';
import { platformLogin } from '../platform/platformService';

// Stable mock t: TenantConsole's data-loading effect depends on `t` (it uses
// translated error messages), so a per-render t would loop the reload forever.
const mockT = (key: string) => key;
const mockI18n = { language: 'en' };

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: mockT, i18n: mockI18n }),
}));

vi.mock('../platform/platformService', () => ({
  getToken: vi.fn(() => null),
  setToken: vi.fn(),
  clearToken: vi.fn(),
  setUnauthorizedHandler: vi.fn(),
  platformLogin: vi.fn(),
  listTenants: vi.fn(),
  createTenant: vi.fn(),
  setTenantStatus: vi.fn(),
  setAccessUntil: vi.fn(),
  resetAdminPassword: vi.fn(),
}));

import { listTenants } from '../platform/platformService';

const tenants = [
  {
    id: '1',
    slug: 'rosa-cafe',
    name: 'Rosa Cafe',
    timezone: 'Europe/Rome',
    status: 'ACTIVE' as const,
    createdAt: '2026-01-01T00:00:00Z',
    accessUntil: null,
    staffCount: 3,
    lastUsedAt: '2026-10-01T00:00:00Z',
    admins: [],
  },
];

describe('TenantConsole', () => {
  beforeEach(() => {
    vi.mocked(listTenants).mockResolvedValue(tenants);
  });

  it('loads tenants into the table and suspend opens a confirmation', async () => {
    render(
      <ToastProvider>
        <TenantConsole />
      </ToastProvider>,
    );

    // Row rendered on desktop table + mobile card.
    expect(await screen.findAllByText('Rosa Cafe').then((els) => els.length)).toBeGreaterThan(0);
    expect(screen.getAllByText('rosa-cafe').length).toBeGreaterThan(0);
    expect(screen.getAllByText('status.active').length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole('button', { name: 'actions.suspend' })[0]);
    expect(screen.getByText('confirm.suspendMsg')).toBeInTheDocument();
  });
});

describe('Platform login gate', () => {
  beforeEach(() => {
    vi.mocked(platformLogin).mockRejectedValue(new Error('unauthorized'));
  });

  it('shows an error on bad credentials', async () => {
    render(
      <ToastProvider>
        <App />
      </ToastProvider>,
    );

    await screen.findByText('login.title');
    fireEvent.change(screen.getByLabelText('login.email'), { target: { value: 'a@b.c' } });
    fireEvent.change(screen.getByLabelText('login.password'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'login.submit' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('login.error');
  });
});
