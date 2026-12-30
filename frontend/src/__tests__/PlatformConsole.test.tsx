import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  archiveTenant: vi.fn(),
  reactivateTenant: vi.fn(),
  listErasureLog: vi.fn(),
}));

import {
  listTenants,
  archiveTenant,
  reactivateTenant,
  listErasureLog,
} from '../platform/platformService';
import enPlatform from '../../public/locales/en/platform.json';
import itPlatform from '../../public/locales/it/platform.json';

const tenants = [
  {
    id: '1',
    slug: 'rosa-cafe',
    name: 'Rosa Cafe',
    timezone: 'Europe/Rome',
    status: 'ACTIVE' as const,
    createdAt: '2026-01-01T00:00:00Z',
    accessUntil: null,
    archivedAt: null,
    staffCount: 3,
    lastUsedAt: '2026-10-01T00:00:00Z',
    admins: [],
  },
];

describe('TenantConsole', () => {
  beforeEach(() => {
    vi.mocked(listTenants).mockResolvedValue(tenants);
    vi.mocked(listErasureLog).mockResolvedValue([
      { id: 1, scope: 'USER', tenantId: '1', pseudonymousRef: '11111111-1111-4111-8111-111111111111', erasedAt: '2026-12-01T00:00:00Z', performedBy: 'sweep', details: null },
    ]);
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

  it('archive action opens the retention-semantics confirm, then archives', async () => {
    vi.mocked(archiveTenant).mockResolvedValue({
      tenant: { ...tenants[0], status: 'ARCHIVED' },
      export: {},
      filename: 'assopos-x.json',
    });

    // jsdom lacks URL.createObjectURL; stub it so the export download runs.
    const objectUrlSpy = vi.fn(() => 'blob:mock');
    const revokeSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: objectUrlSpy, configurable: true, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeSpy, configurable: true, writable: true });

    render(
      <ToastProvider>
        <TenantConsole />
      </ToastProvider>,
    );

    fireEvent.click((await screen.findAllByRole('button', { name: 'actions.archive' }))[0]);
    // Confirm dialog opens with the retention-semantics copy key; the actual
    // wording (export-first, 90d retention, 30d backup rotation) is asserted
    // against the real locale files below (the test t() stub echoes keys).
    expect(screen.getByText('archive.title')).toBeInTheDocument();
    expect(screen.getByText('archive.msg')).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const en = (enPlatform as any).archive.msg as string;
    expect(en).toMatch(/export/i);
    expect(en).toMatch(/90 days/);
    expect(en).toMatch(/backup rotation/i);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(((itPlatform as any).archive.msg as string)).toMatch(/90 giorni/);

    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(archiveTenant).toHaveBeenCalledWith('1');
    // The export document downloads BEFORE the reload re-renders the console:
    // it is the operator's only copy before the retention sweep anonymizes.
    await waitFor(() => expect(objectUrlSpy).toHaveBeenCalledTimes(1));
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock');
  });

  it('renders archived rows with a Reactivate action that calls reactivateTenant', async () => {
    vi.mocked(listTenants).mockResolvedValue([{ ...tenants[0], status: 'ARCHIVED', archivedAt: '2026-11-01T00:00:00Z' }]);
    vi.mocked(reactivateTenant).mockResolvedValue({});

    render(
      <ToastProvider>
        <TenantConsole />
      </ToastProvider>,
    );

    expect(await screen.findAllByText('status.archived').then((els) => els.length)).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'actions.reactivate' })[0]);
    expect(screen.getByText('confirm.reactivateMsg')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(reactivateTenant).toHaveBeenCalledWith('1');
  });

  it('shows the erasure log (pseudonymous refs only)', async () => {
    render(
      <ToastProvider>
        <TenantConsole />
      </ToastProvider>,
    );

    expect(await screen.findByText('erasure.sectionTitle')).toBeInTheDocument();
    expect(screen.getByText('erasure.scope.USER')).toBeInTheDocument();
    expect(screen.getByText('11111111-1111-4111-8111-111111111111')).toBeInTheDocument();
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
