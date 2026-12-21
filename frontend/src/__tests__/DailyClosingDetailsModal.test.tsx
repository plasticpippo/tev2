import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import { DailyClosingDetailsModal } from '../../components/DailyClosingDetailsModal';
import type { DailyClosing } from '../../../shared/types';
import itAdmin from '../../public/locales/it/admin.json';
import enAdmin from '../../public/locales/en/admin.json';

// Resolve keys from the REAL locale file with {{name}} interpolation, so this
// test proves dailyClosing.tillName exists and renders — not just that t()
// echoes keys back.
const tFrom = (dict: Record<string, unknown>) => (key: string, opts?: Record<string, string>) => {
  const value = key.split('.').reduce<unknown>((node, part) => {
    if (node && typeof node === 'object') return (node as Record<string, unknown>)[part];
    return undefined;
  }, dict);
  if (typeof value !== 'string') return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_, name) => opts?.[name] ?? '');
};

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: tFrom(itAdmin as Record<string, unknown>) }),
}));

const closing = {
  id: 7,
  createdAt: '2026-12-21T10:00:00.000Z',
  closedAt: '2026-12-21T10:00:00.000Z',
  userId: 1,
  userName: 'admin',
  summary: {
    transactions: 2,
    totalTax: 1,
    totalTips: 0,
    paymentMethods: {},
    tills: { 'till_1_Main_Bar': { transactions: 2, total: 10 } },
  },
} as DailyClosing;

describe('DailyClosingDetailsModal till labels', () => {
  it('renders the localized till label, not the raw key', () => {
    render(<DailyClosingDetailsModal closing={closing} onClose={() => {}} />);
    expect(screen.getByText('Cassa Main Bar')).toBeInTheDocument();
    expect(screen.queryByText('dailyClosing.tillName')).not.toBeInTheDocument();
  });

  it('dailyClosing.tillName exists in both locales', () => {
    expect((itAdmin.dailyClosing as Record<string, unknown>).tillName).toBe('Cassa {{name}}');
    expect((enAdmin.dailyClosing as Record<string, unknown>).tillName).toBe('Till {{name}}');
  });
});
