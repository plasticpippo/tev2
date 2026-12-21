import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TillStatus } from '../../components/dashboard/TillStatus';
import type { Transaction, Till, User, Settings } from '../../../shared/types';

// Same pattern as TotalSalesTicker.test.tsx: without initialised i18n
// resources t() returns the raw key; initReactI18next is stubbed because
// utils/formatting.ts imports the real i18n singleton.
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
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

// Fixed "now": Friday 21 Aug 2026, 15:00 local — live business day is 21 Aug.
const NOW = new Date(2026, 7, 21, 15, 0, 0);

const makeTx = (id: number, when: Date, overrides: Partial<Transaction> = {}): Transaction => ({
  id,
  items: [],
  subtotal: 10,
  tax: 1,
  tip: 0,
  discount: 0,
  total: 11,
  paymentMethod: 'Cash',
  userId: 1,
  userName: 'cashier',
  tillId: 1,
  tillName: 'Till 1',
  createdAt: when.toISOString(),
  ...overrides,
});

const tills: Till[] = [{ id: 1, name: 'Main Bar' }, { id: 2, name: 'Patio' }];

const users: User[] = [
  { id: 'u-1', name: 'Erminio Braschi', username: 'mino2', role: 'Cashier' },
  { id: 'u-2', name: 'Luigi Verdi', username: 'gigi2', role: 'Cashier' },
];

const renderTillStatus = (transactions: Transaction[], tillsArg: Till[] = [tills[0]]) =>
  render(<TillStatus tills={tillsArg} transactions={transactions} users={users} settings={settings} />);

describe('TillStatus user correlation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves the active user from a username snapshot', () => {
    // Bug 017: transactions snapshot userName as the USERNAME for most rows.
    renderTillStatus([makeTx(1, new Date(2026, 7, 21, 12, 0), { userName: 'mino2' })]);

    expect(screen.getByText(/Erminio Braschi/)).toBeInTheDocument();
    expect(screen.queryByText(/dashboard\.noActivity/)).not.toBeInTheDocument();
    expect(screen.getByText('dashboard.active')).toBeInTheDocument();
  });

  it('still matches legacy rows that snapshot the display name', () => {
    renderTillStatus([makeTx(1, new Date(2026, 7, 21, 12, 0), { userName: 'Erminio Braschi' })]);

    expect(screen.getByText(/Erminio Braschi/)).toBeInTheDocument();
    expect(screen.queryByText(/dashboard\.noActivity/)).not.toBeInTheDocument();
  });

  it('keeps the no-activity placeholder when the till has no transactions', () => {
    // Two tills: tx lands on Patio (till 2); Main Bar (till 1) must stay idle
    // + no-activity while Patio is active with its resolved user.
    renderTillStatus([makeTx(1, new Date(2026, 7, 21, 12, 0), { tillId: 2, userName: 'gigi2' })], tills);

    expect(screen.getByText(/dashboard\.noActivity/)).toBeInTheDocument();
    expect(screen.getByText('dashboard.idle')).toBeInTheDocument();
    expect(screen.getByText(/Luigi Verdi/)).toBeInTheDocument();
    expect(screen.getByText('dashboard.active')).toBeInTheDocument();
  });
});
