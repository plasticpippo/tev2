import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TotalSalesTicker } from '../../components/dashboard/TotalSalesTicker';
import type { Transaction, Settings } from '../../../shared/types';
import { addMoney, roundMoney } from '../../utils/money';
import enAdmin from '../../public/locales/en/admin.json';
import itAdmin from '../../public/locales/it/admin.json';

// Without initialised i18n resources, t() returns the raw key; keep minimal
// {{interpolation}} support for the business-day window label.
// initReactI18next is stubbed because utils/formatting.ts imports the real
// i18n singleton, which registers it via i18next.use().
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      Object.entries(opts ?? {}).reduce(
        (text: string, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
        key,
      ),
  }),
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

// Fixed "now": Friday 21 Aug 2026, 15:00 local. With a 06:00 cutoff the live
// business day is labelled 21 Aug and started at 21 Aug 06:00.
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

const transactions: Transaction[] = [
  makeTx(1, new Date(2026, 7, 21, 12, 0)), // live day (gross 11, cash 11)
  makeTx(2, new Date(2026, 7, 21, 2, 0), { subtotal: 20, tax: 2, total: 22, paymentMethod: 'Card' }), // overnight → 20 Aug day
  makeTx(3, new Date(2026, 7, 20, 20, 0), { subtotal: 30, tax: 3, total: 33 }), // 20 Aug day (cash)
  makeTx(4, new Date(2026, 7, 21, 13, 0), { subtotal: 40, tax: 4, total: 44, status: 'voided' }), // excluded everywhere
  makeTx(5, new Date(2026, 7, 19, 23, 0), { subtotal: 40, tax: 4, tip: 5, total: 49 }), // 19 Aug day
];

// StatCard renders the title <p> followed by the value <p>; pull the amount
// out of the sibling and normalise it across currency locales ("€11.00" /
// "11,00 €" both reduce to 11).
const cardAmount = (titleKey: string): number => {
  const title = screen.getByText(titleKey);
  const value = title.nextElementSibling?.textContent ?? '';
  return Number(value.replace(/[^0-9]/g, '')) / 100;
};

const prevButton = () => screen.getByRole('button', { name: 'dashboard.previousDay' });
const nextButton = () => screen.getByRole('button', { name: 'dashboard.nextDay' });
const dateInput = () => screen.getByLabelText('dashboard.selectBusinessDay') as HTMLInputElement;

const renderTicker = () => render(<TotalSalesTicker transactions={transactions} settings={settings} />);

describe('TotalSalesTicker business-day navigation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the live business day by default and only counts transactions since the cutoff', () => {
    renderTicker();

    expect(screen.getByText('dashboard.currentBusinessDaySales')).toBeInTheDocument();
    expect(cardAmount('dashboard.grossSales')).toBe(11);
    expect(cardAmount('dashboard.totalCash')).toBe(11);
    expect(cardAmount('dashboard.totalCard')).toBe(0);
    // The 13:00 voided transaction must not be counted.
    expect(cardAmount('dashboard.grossSales')).not.toBe(55);

    expect(nextButton()).toBeDisabled();
    expect(screen.queryByText('dashboard.backToToday')).not.toBeInTheDocument();
  });

  it('caps the date input at the current business day', () => {
    renderTicker();
    expect(dateInput().value).toBe('2026-08-21');
    expect(dateInput().max).toBe('2026-08-21');
  });

  it('previous day includes overnight transactions in the earlier business day', () => {
    renderTicker();
    fireEvent.click(prevButton());

    expect(screen.getByText('dashboard.businessDaySales')).toBeInTheDocument();
    // 20 Aug day = 02:00 (card 22) + 20:00 (cash 33) transactions.
    expect(cardAmount('dashboard.grossSales')).toBe(55);
    expect(cardAmount('dashboard.totalCash')).toBe(33);
    expect(cardAmount('dashboard.totalCard')).toBe(22);
    expect(cardAmount('dashboard.totalTax')).toBe(5);

    expect(screen.getByText('dashboard.backToToday')).toBeInTheDocument();
    expect(nextButton()).toBeEnabled();
  });

  it('date input jumps to an arbitrary past business day', () => {
    renderTicker();
    fireEvent.change(dateInput(), { target: { value: '2026-08-19' } });

    expect(screen.getByText('dashboard.businessDaySales')).toBeInTheDocument();
    expect(cardAmount('dashboard.grossSales')).toBe(49);
    expect(cardAmount('dashboard.totalTips')).toBe(5);
  });

  it('next day returns to the live view and disables there', () => {
    renderTicker();
    fireEvent.click(prevButton());
    fireEvent.click(nextButton());

    expect(screen.getByText('dashboard.currentBusinessDaySales')).toBeInTheDocument();
    expect(cardAmount('dashboard.grossSales')).toBe(11);
    expect(nextButton()).toBeDisabled();
  });

  it('picking the current day in the input returns to the live view', () => {
    renderTicker();
    fireEvent.change(dateInput(), { target: { value: '2026-08-20' } });
    expect(screen.getByText('dashboard.businessDaySales')).toBeInTheDocument();

    fireEvent.change(dateInput(), { target: { value: '2026-08-21' } });
    expect(screen.getByText('dashboard.currentBusinessDaySales')).toBeInTheDocument();
    expect(cardAmount('dashboard.grossSales')).toBe(11);
  });

  it('Today button resets to the live view', () => {
    renderTicker();
    fireEvent.click(prevButton());
    fireEvent.click(screen.getByText('dashboard.backToToday'));

    expect(screen.getByText('dashboard.currentBusinessDaySales')).toBeInTheDocument();
    expect(cardAmount('dashboard.grossSales')).toBe(11);
  });

  it('renders the VAT-excluded card as gross minus tax on the live day', () => {
    renderTicker();

    // Live day: subtotal 10, tax 1, total 11 → IVA esclusa 10.
    expect(cardAmount('dashboard.netExcludingVat')).toBe(10);
    // Money-utils invariant: IVA esclusa = gross − tax.
    expect(cardAmount('dashboard.netExcludingVat')).toBe(
      roundMoney(addMoney(cardAmount('dashboard.grossSales'), -cardAmount('dashboard.totalTax'))),
    );
    // The two "net" cards coincide (paid total) but the IVA-excluded one differs.
    expect(cardAmount('dashboard.netExcludingVat')).not.toBe(cardAmount('dashboard.grossSales'));
  });

  it('renders the VAT-excluded card on past days without tips', () => {
    renderTicker();
    fireEvent.click(prevButton());
    // 20 Aug: subtotals 20 + 30 = 50, tax 2 + 3 = 5 → IVA esclusa 50.
    expect(cardAmount('dashboard.netExcludingVat')).toBe(50);

    fireEvent.change(dateInput(), { target: { value: '2026-08-19' } });
    // 19 Aug: subtotal 40, tax 4, tip 5 → IVA esclusa 40 (tips excluded).
    expect(cardAmount('dashboard.netExcludingVat')).toBe(40);
  });
});

// Bug 022 label semantics: the stored split makes subtotal+tax+tip equal the
// stored total, so 'Lorde'/'Nette' are identical by construction — the net
// card is renamed and the unrendered subtotal becomes its own card.
describe('TotalSalesTicker label keys', () => {
  it('renames the net card and adds the VAT-excluded key in both locales', () => {
    expect(itAdmin.dashboard.netSales).toBe('Netto sconti');
    expect(itAdmin.dashboard.netExcludingVat).toBe('Vendite (IVA esclusa)');
    expect(enAdmin.dashboard.netSales).toBe('Net after discounts');
    expect(enAdmin.dashboard.netExcludingVat).toBe('Sales (VAT excluded)');
  });
});
