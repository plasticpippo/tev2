import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GlobalDataProvider, useGlobalDataContext } from '../../contexts/GlobalDataContext';

// Bug 010: a cashier session skips the four AdminPanel-only collections
// (users, transactions, stockAdjustments, orderActivityLogs) on cold start —
// the AdminPanel never mounts for non-Admin sessions, so nothing POS-mounted
// consumes them. Admin sessions keep the full fan-out.

const mocks = vi.hoisted(() => {
  const currentUser = { id: 'u1', name: 'U', username: 'u', role: 'Cashier' };
  const listNames = [
    'getProducts', 'getCategories', 'getUsers', 'getTills', 'getTransactions', 'getTabs',
    'getStockItems', 'getStockAdjustments', 'getOrderActivityLogs', 'getRooms', 'getTables',
    'getTableChecks', 'getTaxRates',
  ];
  return {
    currentUser,
    ...Object.fromEntries(listNames.map((n) => [n, vi.fn(() => Promise.resolve([]))])),
    getSettings: vi.fn(() => Promise.resolve({ name: 'POS' })),
  };
});

vi.mock('../../services/apiService', () => mocks);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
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
    handleLogout: vi.fn(),
  }),
}));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ addToast: vi.fn() }) }));

const Probe: React.FC = () => {
  useGlobalDataContext();
  return <div />;
};

const renderProvider = () =>
  render(
    <GlobalDataProvider>
      <Probe />
    </GlobalDataProvider>,
  );

describe('GlobalDataContext role-gated fetch fan-out (bug 010)', () => {
  beforeEach(() => {
    mocks.currentUser.role = 'Cashier';
    Object.values(mocks).forEach((m) => {
      if (typeof m === 'function' && 'mockClear' in m) (m as ReturnType<typeof vi.fn>).mockClear();
    });
  });

  it('a cashier session skips the AdminPanel-only endpoints', async () => {
    renderProvider();
    await waitFor(() => expect(mocks.getProducts).toHaveBeenCalled());
    await waitFor(() => expect(mocks.getSettings).toHaveBeenCalled());

    expect(mocks.getUsers).not.toHaveBeenCalled();
    expect(mocks.getTransactions).not.toHaveBeenCalled();
    expect(mocks.getStockAdjustments).not.toHaveBeenCalled();
    expect(mocks.getOrderActivityLogs).not.toHaveBeenCalled();
    // POS-needed endpoints still fetch.
    expect(mocks.getTabs).toHaveBeenCalled();
    expect(mocks.getTables).toHaveBeenCalled();
  });

  it('an Admin session still fetches the full fan-out', async () => {
    mocks.currentUser.role = 'Admin';
    renderProvider();
    await waitFor(() => expect(mocks.getUsers).toHaveBeenCalled());
    await waitFor(() => expect(mocks.getTransactions).toHaveBeenCalled());
    expect(mocks.getStockAdjustments).toHaveBeenCalled();
    expect(mocks.getOrderActivityLogs).toHaveBeenCalled();
    expect(mocks.getProducts).toHaveBeenCalled();
  });
});
