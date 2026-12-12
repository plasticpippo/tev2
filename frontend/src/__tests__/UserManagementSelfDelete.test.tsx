import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import { UserManagement } from '../../components/UserManagement';
import type { User, Transaction, OrderActivityLog, Settings } from '../../../shared/types';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../services/userService', () => ({
  saveUser: vi.fn(),
  deleteUser: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../../utils/persistState', () => ({
  loadPersistedState: () => ({ currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'Me', username: 'me', role: 'Admin' } }),
}));

const users: User[] = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Me', username: 'me', role: 'Admin' },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Other', username: 'other', role: 'Admin' },
];

const renderPage = () =>
  render(
    <MemoryRouter>
      <UserManagement
        users={users}
        transactions={[] as Transaction[]}
        orderActivityLogs={[] as OrderActivityLog[]}
        settings={{} as Settings}
        onDataUpdate={vi.fn()}
      />
    </MemoryRouter>,
  );

describe('UserManagement self-delete', () => {
  it('hides Remove (anonymize) on the logged-in admin own row, keeps it for others', () => {
    renderPage();
    // DataTable renders each row twice (desktop table + mobile card), so the
    // "Other" user contributes exactly 2 Remove buttons and "Me" contributes 0.
    const deleteButtons = screen.getAllByRole('button', { name: 'users.removeAnonymize' });
    expect(deleteButtons).toHaveLength(2);
    deleteButtons.forEach((btn) => {
      const scope = btn.closest('tr') ?? btn.closest('div.bg-slate-800');
      expect(scope?.textContent).toContain('Other');
    });

    const ownRow = screen.getAllByText('Me')[0].closest('tr') as HTMLTableRowElement;
    expect(within(ownRow).queryByRole('button', { name: 'users.removeAnonymize' })).toBeNull();
    // Mobile card: a later "Me" occurrence inside the stacked-card container.
    const meInCard = screen.getAllByText('Me').find((el) => el.closest('div.bg-slate-800'));
    expect(meInCard).toBeDefined();
    const ownCard = meInCard!.closest('div.bg-slate-800') as HTMLDivElement;
    expect(within(ownCard).queryByRole('button', { name: 'users.removeAnonymize' })).toBeNull();
  });
});
