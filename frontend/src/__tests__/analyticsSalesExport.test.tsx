import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, describe, it, expect } from 'vitest';
import { BreakdownSection } from '../../components/analytics/BreakdownSection';
// The mocks below cut the import chain (services → apiBase → i18n), so
// initialize react-i18next explicitly and preload the admin namespace —
// translations lazy-load from public/locales, and the button name/toast text
// assertions need them resolved before render.
import i18n from '../i18n';
import { beforeAll } from 'vitest';
import { useToast } from '../../contexts/ToastContext';

beforeAll(async () => {
  await i18n.loadNamespaces(['admin']);
});

// Grab the addToast handle from the mocked context module.
const { addToastMock } = vi.hoisted(() => ({ addToastMock: vi.fn() }));
vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

const fetchSalesExportMock = vi.fn();
vi.mock('../../services/analyticsService', () => ({
  fetchPaymentMix: vi.fn(() => Promise.resolve({ items: [], summary: { count: 0, gross: 0, tip: 0, net: 0 } })),
  fetchStaffPerformance: vi.fn(() => Promise.resolve([])),
  fetchTillSales: vi.fn(() => Promise.resolve([])),
  fetchSalesExport: (...args: unknown[]) => fetchSalesExportMock(...args),
}));

const createObjectURLMock = vi.fn(() => 'blob:mock-url');
const revokeObjectURLMock = vi.fn();

const renderSection = () =>
  render(
    <BreakdownSection
      transactions={[]}
      settings={{} as never}
      dateRange="custom"
      selectedDate={new Date(2026, 3, 1)} // Apr 1 2026
    />
  );

describe('BreakdownSection raw sales export button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectURLMock as unknown as typeof URL.revokeObjectURL;
  });

  it('renders the export button', () => {
    renderSection();
    expect(screen.getByRole('button', { name: 'Export sales (CSV)' })).toBeInTheDocument();
  });

  it('fetches the export URL with auth headers via the service and blob-downloads the response', async () => {
    fetchSalesExportMock.mockResolvedValue({
      ok: true,
      status: 200,
      blob: () => Promise.resolve(new Blob(['\ufeffDate;...\r\n'], { type: 'text/csv;charset=utf-8' })),
    });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Export sales (CSV)' }));

    await waitFor(() => {
      expect(fetchSalesExportMock).toHaveBeenCalledTimes(1);
    });
    // custom range: from = selectedDate, to = today (rangeToParams)
    const [from, to, lang] = fetchSalesExportMock.mock.calls[0];
    expect(from).toBe('2026-04-01');
    expect(to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(lang).toBe('en');

    await waitFor(() => {
      expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    });
    expect(createObjectURLMock.mock.calls[0][0]).toBeInstanceOf(Blob);
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-url');
  });

  it('shows the tooLarge toast on 400 and does not download', async () => {
    fetchSalesExportMock.mockResolvedValue({ ok: false, status: 400 });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Export sales (CSV)' }));

    await waitFor(() => {
      expect(addToastMock).toHaveBeenCalledTimes(1);
    });
    expect(addToastMock).toHaveBeenCalledWith(
      expect.stringContaining('narrow the date range'),
      'warning'
    );
    expect(createObjectURLMock).not.toHaveBeenCalled();
  });

  it('shows an error toast on a non-400 failure', async () => {
    fetchSalesExportMock.mockResolvedValue({ ok: false, status: 500 });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Export sales (CSV)' }));

    await waitFor(() => {
      expect(addToastMock).toHaveBeenCalledWith('Sales export failed.', 'error');
    });
    expect(createObjectURLMock).not.toHaveBeenCalled();
  });

  it('disables the button while the request is in flight (loading state)', async () => {
    let resolveFetch: (v: unknown) => void = () => {};
    fetchSalesExportMock.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      })
    );
    renderSection();
    const button = screen.getByRole('button', { name: 'Export sales (CSV)' });
    fireEvent.click(button);
    expect(button).toBeDisabled();

    resolveFetch({ ok: false, status: 400 });
    await waitFor(() => {
      expect(button).not.toBeDisabled();
    });
  });
});
