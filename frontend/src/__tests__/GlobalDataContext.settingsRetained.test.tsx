import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GlobalDataProvider, useGlobalDataContext } from '../../contexts/GlobalDataContext';
import { saveOfflineCatalog } from '../../utils/offlineStore';
import type { Settings } from '../../../shared/types';

// A failed settings reload must keep the last known settings: null tears the
// whole app down to the "POS cannot operate" screen (MainPOSInterface), so one
// transient 5xx on a background refresh must not wipe a loaded settings object.

const mocks = vi.hoisted(() => {
  // Stable identities: fetchData depends on t/addToast/handleLogout/currentUser,
  // so fresh objects per render would re-run the mount effect in a loop.
  const addToast = vi.fn();
  const handleLogout = vi.fn();
  const t = (key: string) => key;
  const currentUser = { id: 'u1', name: 'U', username: 'u', role: 'Admin' };
  const listNames = [
    'getProducts', 'getCategories', 'getUsers', 'getTills', 'getTransactions', 'getTabs',
    'getStockItems', 'getStockAdjustments', 'getOrderActivityLogs', 'getRooms', 'getTables',
    'getTableChecks', 'getTaxRates',
  ];
  return {
    getSettings: vi.fn(),
    addToast,
    handleLogout,
    t,
    currentUser,
    ...Object.fromEntries(listNames.map((n) => [n, vi.fn(() => Promise.resolve([]))])),
  };
});

vi.mock('../../services/apiService', () => mocks);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock('../../services/apiBase', () => ({ subscribeToUpdates: () => () => {}, isAuthTokenReady: () => true }));
vi.mock('../../utils/persistState', () => ({
  loadPersistedState: () => ({ tenantSlug: null, assignedTillId: 1, assignedTillName: 'Main Bar' }),
  updatePersistedState: vi.fn(),
}));
vi.mock('../../utils/offlineStore', () => ({ saveOfflineCatalog: vi.fn(() => Promise.resolve()) }));
vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({
    assignedTillId: 1,
    currentUser: mocks.currentUser,
    handleLogout: mocks.handleLogout,
  }),
}));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ addToast: mocks.addToast }) }));

let ctx: ReturnType<typeof useGlobalDataContext> | null = null;
const Probe: React.FC = () => {
  ctx = useGlobalDataContext();
  return <div data-testid="settings-name">{ctx.appData.settings?.name ?? 'NO_SETTINGS'}</div>;
};

const renderProvider = () =>
  render(
    <GlobalDataProvider>
      <Probe />
    </GlobalDataProvider>,
  );

describe('GlobalDataContext settings on failed reload', () => {
  beforeEach(() => {
    mocks.getSettings.mockReset();
    ctx = null;
  });

  it('keeps the last known settings when a refresh fails to reload them', async () => {
    const settings = { name: 'The Velvet Lounge' } as unknown as Settings;
    mocks.getSettings.mockResolvedValueOnce(settings);
    renderProvider();
    await waitFor(() => expect(screen.getByTestId('settings-name')).toHaveTextContent('The Velvet Lounge'));

    mocks.getSettings.mockRejectedValueOnce(new Error('503'));
    await act(async () => {
      await ctx!.fetchData();
    });
    expect(screen.getByTestId('settings-name')).toHaveTextContent('The Velvet Lounge');
  });

  it('still reports missing settings when the very first load fails', async () => {
    mocks.getSettings.mockRejectedValueOnce(new Error('503'));
    renderProvider();
    await waitFor(() => expect(ctx!.isLoading).toBe(false));
    expect(screen.getByTestId('settings-name')).toHaveTextContent('NO_SETTINGS');
  });

  it('skips the offline catalog snapshot on a partial sweep failure (no empty-catalog poisoning)', async () => {
    vi.mocked(saveOfflineCatalog).mockClear();
    mocks.getSettings.mockResolvedValueOnce({ name: 'S' } as unknown as Settings);
    mocks.getProducts.mockRejectedValueOnce(new Error('503')); // partial failure
    renderProvider();
    await waitFor(() => expect(ctx!.isLoading).toBe(false));
    // Fallback [] must NOT be stored as the kiosk offline catalog (audit 056).
    expect(vi.mocked(saveOfflineCatalog)).not.toHaveBeenCalled();

    // Positive control: a fully-successful sweep snapshots.
    vi.mocked(saveOfflineCatalog).mockClear();
    mocks.getSettings.mockResolvedValueOnce({ name: 'S' } as unknown as Settings);
    await act(async () => {
      await ctx!.fetchData();
    });
    expect(vi.mocked(saveOfflineCatalog)).toHaveBeenCalled();
  });
});
