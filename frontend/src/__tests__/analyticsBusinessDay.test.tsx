import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Settings, Transaction } from '../../../shared/types';

// Night-hour regression (bug 015): before businessDayEndHour the analytics
// 'Oggi' queries must use the business-day LABEL (yesterday's calendar day),
// not calendar today. Fixed "now": Mon 21 Dec 2026, 01:30 local.
const NOW = new Date(2026, 11, 21, 1, 30, 0);

const settings: Settings = {
  tax: { mode: 'inclusive' },
  businessDay: {
    autoStartTime: '06:00',
    businessDayEndHour: '06:00',
    lastManualClose: null,
    autoCloseEnabled: false,
  },
};

const makeTx = (id: number): Transaction => ({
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
  createdAt: NOW.toISOString(),
});

// react-i18next mocked t() — keys only, like TotalSalesTicker.test.tsx.
// initReactI18next is stubbed because utils/formatting.ts imports the real
// i18n singleton.
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../services/apiBase', () => ({
  isAuthTokenReady: () => true,
  getAuthHeaders: () => ({}),
}));

// Cut AnalyticsPanel's heavy children; keep the rangeToParams export the
// panel imports from BreakdownSection.
vi.mock('../../components/analytics/HourlySalesChart', () => ({ HourlySalesChart: () => null }));
vi.mock('../../components/analytics/SalesTrendChart', () => ({ SalesTrendChart: () => null }));
vi.mock('../../components/analytics/TopPerformers', () => ({ TopPerformers: () => null }));
vi.mock('../../components/analytics/ComparisonToggle', () => ({ ComparisonToggle: () => null }));
vi.mock('../../components/analytics/BreakdownSection', () => ({
  BreakdownSection: () => null,
  rangeToParams: () => ({ startDate: '', endDate: '' }),
}));
// DatePicker stub: picking always selects calendar today (21 Dec 00:00) —
// the "stale custom date" scenario.
vi.mock('../../components/analytics/DatePicker', () => ({
  DatePicker: ({ onDateChange }: { onDateChange: (d: Date | null) => void }) =>
    React.createElement('button', { onClick: () => onDateChange(new Date(2026, 11, 21)) }, 'pick'),
}));

const fetchMock = vi.fn();
const emptyHourly = {
  date: '',
  businessDayStart: '',
  businessDayEnd: '',
  hourlyData: [],
  summary: { totalSales: 0, totalTransactions: 0, peakHour: '', peakHourTotal: 0, averageHourly: 0 },
};

const fetchProfitDashboardMock = vi.fn();
vi.mock('../../services/costManagementService', () => ({
  fetchProfitDashboard: (...args: unknown[]) => fetchProfitDashboardMock(...args),
}));

// Profit panel renders recharts directly — stub every named export it uses.
vi.mock('recharts', () => ({
  ResponsiveContainer: () => null,
  ComposedChart: () => null,
  BarChart: () => null,
  Bar: () => null,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
  Legend: () => null,
}));

import { AnalyticsPanel } from '../../components/AnalyticsPanel';
import { ProfitAnalyticsPanel } from '../../components/ProfitAnalyticsPanel';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  fetchMock.mockResolvedValue({ ok: true, json: async () => emptyHourly });
  vi.stubGlobal('fetch', fetchMock);
  fetchProfitDashboardMock.mockResolvedValue({
    summary: null,
    comparison: null,
    byCategory: [],
    byProduct: [],
    trend: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const lastFetchUrl = (): string => {
  const calls = fetchMock.mock.calls;
  return String(calls[calls.length - 1]?.[0]);
};

describe('AnalyticsPanel business-day "Oggi" (bug 015)', () => {
  it('initialises the hourly query to the business-day label at 01:30', async () => {
    render(
      <AnalyticsPanel
        transactions={[makeTx(1)]}
        products={[]}
        categories={[]}
        settings={settings}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastFetchUrl()).toContain('date=2026-12-20');
  });

  it('resets a stale custom date back to the business-day label on the Oggi chip', async () => {
    render(
      <AnalyticsPanel
        transactions={[makeTx(1)]}
        products={[]}
        categories={[]}
        settings={settings}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'analytics.custom' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick' }));
    await waitFor(() => expect(lastFetchUrl()).toContain('date=2026-12-21'));

    fireEvent.click(screen.getByRole('button', { name: 'analytics.today' }));
    await waitFor(() => expect(lastFetchUrl()).toContain('date=2026-12-20'));
  });
});

describe('ProfitAnalyticsPanel business-day "Oggi" (bug 015)', () => {
  it('queries the business-day label at 01:30, not calendar today', async () => {
    render(<ProfitAnalyticsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'analytics.today' }));
    await waitFor(() => expect(fetchProfitDashboardMock).toHaveBeenCalled());
    const [startDate, endDate] = fetchProfitDashboardMock.mock.calls[
      fetchProfitDashboardMock.mock.calls.length - 1
    ];
    expect(startDate).toBe('2026-12-20');
    expect(endDate).toBe('2026-12-20');
  });
});

describe('ComparisonChart negative difference (bug 016)', () => {
  it('renders the minus sign on a negative euro difference', async () => {
    const { ComparisonChart } = await import('../../components/analytics/ComparisonChart');
    const hourly = (total: number) => [
      { hour: '08:00', total, transactionCount: 1, averageTransaction: total },
    ];
    const data = {
      period1: { date: '2026-12-21', businessDayStart: '', businessDayEnd: '', hourlyData: hourly(0), summary: { totalSales: 0, totalTransactions: 0, peakHour: '', peakHourTotal: 0, averageHourly: 0 } },
      period2: { date: '2026-12-20', businessDayStart: '', businessDayEnd: '', hourlyData: hourly(298.51), summary: { totalSales: 298.51, totalTransactions: 1, peakHour: '', peakHourTotal: 0, averageHourly: 0 } },
      comparison: {
        hourlyDifferences: [{ hour: '08:00', difference: -298.51, percentChange: -100 }],
        summaryDifference: { totalSalesDifference: -298.51, totalSalesPercentChange: -100, transactionCountDifference: -1, transactionCountPercentChange: -100 },
      },
    };
    const { container } = render(<ComparisonChart data={data as never} />);
    expect(container.textContent).toContain('−€298,51');
  });
});

describe('DailyClosingSummaryView click target (bug 021)', () => {
  it('renders the Vedi Dettagli button with the 44px min-height class', async () => {
    vi.doMock('../../services/dailyClosingService', () => ({
      getDailyClosings: vi.fn().mockResolvedValue([
        {
          id: 1,
          createdAt: NOW.toISOString(),
          closedAt: NOW.toISOString(),
          summary: { transactions: 37, totalTax: 1, totalTips: 0, paymentMethods: {}, tills: {} },
          userId: 1,
          userName: 'cashier',
        },
      ]),
    }));
    const { DailyClosingSummaryView } = await import('../../components/DailyClosingSummaryView');
    const { container } = render(<DailyClosingSummaryView currentUserRole="Admin" />);
    await waitFor(() => expect(container.querySelector('table')).toBeInTheDocument());
    const button = screen.getByRole('button', { name: 'dailyClosing.table.viewDetails' });
    expect(button.className).toContain('min-h-11');
  });
});
