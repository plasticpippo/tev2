import React, { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { format, subDays } from 'date-fns';
import type { Transaction, Settings } from '@shared/types';
import { formatCurrency, normalizePaymentMethod } from '../../utils/formatting';
import { addMoney } from '../../utils/money';
import { fetchPaymentMix, fetchStaffPerformance, fetchTillSales, fetchSalesExport } from '../../services/analyticsService';
import { useToast } from '../../contexts/ToastContext';
import type { PaymentMixResult, StaffPerformanceItem, TillSalesItem } from '../../services/analyticsService';

export type DateRange = 'today' | 'week' | 'month' | 'year' | 'custom';

interface BreakdownSectionProps {
  transactions: Transaction[];
  settings: Settings;
  dateRange: DateRange;
  selectedDate: Date;
}

// --- Pure helpers (exported for tests) ---

/** Serializes rows to CSV with ';' separator (Excel-IT). Quotes fields
 *  containing ';', '"' or newlines; doubles inner quotes. */
export const toCsv = (headers: string[], rows: (string | number)[][]): string => {
  const esc = (v: string | number): string => {
    const s = String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map(r => r.map(esc).join(';')).join('\r\n');
};

/** Buckets transactions into a 7x24 grid (day-of-week × local hour),
 *  summing totals. Grid[day][hour] where day = Date#getDay() (0=Sunday). */
export const bucketDayHour = (txs: { createdAt: string; total: number }[]): number[][] => {
  const grid: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const tx of txs) {
    const d = new Date(tx.createdAt);
    grid[d.getDay()][d.getHours()] += tx.total;
  }
  return grid;
};

const startOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Maps the panel's date range to the startDate/endDate strings the
 *  business-day-window endpoints expect. */
export const rangeToParams = (dateRange: DateRange, selectedDate: Date): { startDate: string; endDate: string } => {
  const today = startOfDay(new Date());
  let start = today;
  let end = today;
  switch (dateRange) {
    case 'week': start = subDays(today, 7); break;
    case 'month': start = subDays(today, 30); break;
    case 'year': start = subDays(today, 365); break;
    // Custom is a single-day picker — bound both ends to that day
    case 'custom': start = startOfDay(selectedDate); end = start; break;
    case 'today': start = today; break;
  }
  return { startDate: format(start, 'yyyy-MM-dd'), endDate: format(end, 'yyyy-MM-dd') };
};

const downloadCsv = (filename: string, csv: string): void => {
  // BOM prefix so Excel-IT opens UTF-8 correctly
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};

// --- Small presentational bits ---

const ExportButton: React.FC<{ onClick: () => void; label: string }> = ({ onClick, label }) => (
  <button
    onClick={onClick}
    className="px-2 py-1 min-h-11 text-xs bg-slate-700 hover:bg-slate-600 rounded transition text-white"
  >
    {label}
  </button>
);

const BreakdownTable: React.FC<{
  title: string;
  headers: string[];
  rows: (string | number)[][];
  renderRow: (row: (string | number)[]) => React.ReactNode;
  csvFilename: string;
  exportLabel: string;
}> = ({ title, headers, rows, renderRow, csvFilename, exportLabel }) => {
  const exportCsv = () => downloadCsv(csvFilename, toCsv(headers, rows));
  return (
    <div className="bg-slate-800 rounded-lg p-4">
      <div className="flex justify-between items-center mb-2">
        <h4 className="text-sm font-semibold text-slate-300">{title}</h4>
        <ExportButton onClick={exportCsv} label={exportLabel} />
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-500">—</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-400">
                {headers.map(h => <th key={h} className="px-2 py-1">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-t border-slate-700 text-slate-300">
                  {renderRow(row)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// Column 0 is the name, column 1 the transaction count, the rest money columns
const cell = (v: string | number, i: number) => (
  <td key={i} className="px-2 py-1 whitespace-nowrap">{typeof v === 'number' && i > 1 ? formatCurrency(v) : v}</td>
);

// --- Main section ---

export const BreakdownSection: React.FC<BreakdownSectionProps> = ({ transactions, dateRange, selectedDate }) => {
  const { t, i18n } = useTranslation('admin');
  const { addToast } = useToast();
  const [paymentMix, setPaymentMix] = useState<PaymentMixResult | null>(null);
  const [staff, setStaff] = useState<StaffPerformanceItem[]>([]);
  const [tills, setTills] = useState<TillSalesItem[]>([]);
  const [failed, setFailed] = useState(false);
  const [exportingSales, setExportingSales] = useState(false);

  const { startDate, endDate } = rangeToParams(dateRange, selectedDate);
  const rangeLabel = dateRange === 'custom' ? format(selectedDate, 'yyyy-MM-dd') : dateRange;

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    Promise.all([fetchPaymentMix(startDate, endDate), fetchStaffPerformance(startDate, endDate), fetchTillSales(startDate, endDate)])
      .then(([mix, staffData, tillData]) => {
        if (cancelled) return;
        setPaymentMix(mix);
        setStaff(staffData);
        setTills(tillData);
      })
      .catch(err => {
        console.error('Failed to fetch breakdown data:', err);
        if (!cancelled) setFailed(true);
      });
    return () => { cancelled = true; };
  }, [startDate, endDate]);

  const mixRows = useMemo(() => {
    if (!paymentMix) return [];
    // Legacy rows store mixed casings ('CASH'/'cash'/'card') — merge into one row per method
    const grouped = new Map<string, { count: number; gross: number; tip: number; net: number }>();
    for (const i of paymentMix.items) {
      const key = normalizePaymentMethod(i.paymentMethod);
      const acc = grouped.get(key) ?? { count: 0, gross: 0, tip: 0, net: 0 };
      acc.count += i.count;
      acc.gross = addMoney(acc.gross, i.gross);
      acc.tip = addMoney(acc.tip, i.tip);
      acc.net = addMoney(acc.net, i.net);
      grouped.set(key, acc);
    }
    const rows: (string | number)[][] = Array.from(grouped, ([method, s]) => [method, s.count, s.gross, s.tip, s.net]);
    if (paymentMix.summary) rows.push([t('analytics.total'), paymentMix.summary.count, paymentMix.summary.gross, paymentMix.summary.tip, paymentMix.summary.net]);
    return rows;
  }, [paymentMix, t]);

  const staffRows = useMemo(
    () => staff.map(s => [s.userName, s.txCount, s.gross, s.tip, s.avgTx]),
    [staff]
  );
  const tillRows = useMemo(
    () => tills.map(ti => [ti.tillName, ti.txCount, ti.gross]),
    [tills]
  );

  // Heatmap from the transactions the panel already has (voided excluded)
  const heatmap = useMemo(
    () => bucketDayHour(transactions.filter(tx => tx.status !== 'voided')),
    [transactions]
  );
  const maxCell = useMemo(() => Math.max(0, ...heatmap.flat()), [heatmap]);

  const dayNames = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(i18n.language, { weekday: 'short' });
    // 2023-01-01 was a Sunday (getDay() === 0)
    return Array.from({ length: 7 }, (_, d) => fmt.format(new Date(2023, 0, 1 + d)));
  }, [i18n.language]);

  const exportLabel = t('analytics.breakdown.exportCsv');

  // Server-built raw sales CSV (voids included) — separate from the per-table
  // client-side toCsv exports above.
  const handleExportSales = async () => {
    setExportingSales(true);
    try {
      const lang = i18n.language?.startsWith('it') ? 'it' : 'en';
      const res = await fetchSalesExport(startDate, endDate, lang);
      if (res.status === 400) {
        addToast(t('analytics.breakdown.exportSalesTooLarge'), 'warning');
        return;
      }
      if (!res.ok) {
        addToast(t('analytics.breakdown.exportSalesError'), 'error');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `assoPOS-sales-${startDate}_${endDate}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      addToast(t('analytics.breakdown.exportSalesError'), 'error');
    } finally {
      setExportingSales(false);
    }
  };

  return (
    <section aria-label={t('analytics.breakdown.title')}>
      <div className="flex justify-between items-center mb-2">
        <h3 className="text-lg font-bold text-slate-300">{t('analytics.breakdown.title')}</h3>
        <button
          onClick={handleExportSales}
          disabled={exportingSales}
          className="px-2 py-1 min-h-11 text-xs bg-slate-700 hover:bg-slate-600 rounded transition text-white disabled:opacity-50"
        >
          {t('analytics.breakdown.exportSales')}
        </button>
      </div>
      {failed && <p className="text-red-400 text-sm mb-2">{t('analytics.breakdown.fetchError')}</p>}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <BreakdownTable
          title={t('analytics.breakdown.paymentMix')}
          headers={[t('analytics.breakdown.method'), t('analytics.breakdown.txCount'), t('analytics.breakdown.gross'), t('analytics.breakdown.tip'), t('analytics.breakdown.net')]}
          rows={mixRows}
          renderRow={row => row.map(cell)}
          csvFilename={`assoPOS-payment-mix-${rangeLabel}.csv`}
          exportLabel={exportLabel}
        />
        <BreakdownTable
          title={t('analytics.breakdown.staffPerformance')}
          headers={[t('analytics.breakdown.staffName'), t('analytics.breakdown.txCount'), t('analytics.breakdown.gross'), t('analytics.breakdown.tip'), t('analytics.breakdown.avgTx')]}
          rows={staffRows}
          renderRow={row => row.map(cell)}
          csvFilename={`assoPOS-staff-performance-${rangeLabel}.csv`}
          exportLabel={exportLabel}
        />
        <BreakdownTable
          title={t('analytics.breakdown.tillSales')}
          headers={[t('analytics.breakdown.tillName'), t('analytics.breakdown.txCount'), t('analytics.breakdown.gross')]}
          rows={tillRows}
          renderRow={row => row.map(cell)}
          csvFilename={`assoPOS-till-sales-${rangeLabel}.csv`}
          exportLabel={exportLabel}
        />
      </div>

      {/* 7x24 day-of-week/hour heatmap: plain CSS grid, intensity by total */}
      <div className="bg-slate-800 rounded-lg p-4 mt-4">
        <h4 className="text-sm font-semibold text-slate-300 mb-2">{t('analytics.breakdown.heatmap')}</h4>
        <div
          role="img"
          aria-label={t('analytics.breakdown.heatmapAria')}
          className="grid gap-px"
          style={{ gridTemplateColumns: 'auto repeat(24, minmax(0, 1fr))' }}
        >
          <div />
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="text-[9px] text-slate-500 text-center">{h}</div>
          ))}
          {heatmap.map((rowHours, day) => (
            <React.Fragment key={day}>
              <div className="text-[10px] text-slate-500 pr-1">{dayNames[day]}</div>
              {rowHours.map((value, hour) => {
                const alpha = maxCell > 0 ? value / maxCell : 0;
                return (
                  <div
                    key={hour}
                    title={`${dayNames[day]} ${hour}:00 — ${formatCurrency(value)}`}
                    className="h-3 rounded-sm"
                    style={{ backgroundColor: `rgba(245, 158, 11, ${0.08 + 0.92 * alpha})` }}
                  />
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
    </section>
  );
};
