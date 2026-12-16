import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateOnly } from '../../utils/formatting';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Cell,
} from 'recharts';
import type { Transaction, Settings } from '@shared/types';
import { formatCurrency } from '../../utils/formatting';
import { getBusinessDayStart } from '../../utils/time';
import { CHART_THEME } from './chartTheme';

interface HourlyDataPoint {
  hour: string;
  total: number;
  transactionCount: number;
  averageTransaction?: number;
}

interface HourlySalesData {
  date: string;
  businessDayStart: string;
  businessDayEnd: string;
  hourlyData: HourlyDataPoint[];
  summary: {
    totalSales: number;
    totalTransactions: number;
    peakHour: string;
    peakHourTotal?: number;
    averageHourly?: number;
  };
}

interface HourlySalesChartProps {
  transactions: Transaction[];
  settings: Settings;
  hourlyData?: HourlySalesData;
  targetDate?: Date;
}

interface HourData {
  label: string;
  total: number;
  transactionCount: number;
}

interface HourlyTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: HourData }>;
  label?: string;
}

const HourlyTooltipContent: React.FC<HourlyTooltipProps> = ({ active, payload, label }) => {
  const { t } = useTranslation('admin');

  if (!active || !payload || payload.length === 0) return null;
  const entry = payload[0].payload;
  if (!entry) return null;

  return (
    <div style={CHART_THEME.tooltipStyle} className="p-3 text-sm">
      <p className="text-slate-300 font-medium mb-1">{label}</p>
      <p className="text-white">
        {t('analytics.totalSales')}: {formatCurrency(entry.total)}
      </p>
      <p className="text-slate-400">
        {entry.transactionCount} {t('analytics.transactions')}
      </p>
    </div>
  );
};

export const HourlySalesChart: React.FC<HourlySalesChartProps> = ({
  transactions,
  settings,
  hourlyData: serverData,
  targetDate
}) => {
  const { t } = useTranslation('admin');

  // Use server-side data if available, otherwise fall back to client-side calculation
  const hourlyData = useMemo((): HourData[] => {
    if (serverData) {
      return serverData.hourlyData.map(h => ({
        label: h.hour,
        total: h.total,
        transactionCount: h.transactionCount
      }));
    }

    // Fallback to client-side calculation for backward compatibility
    const businessDayStart = getBusinessDayStart(settings);
    const startHour = businessDayStart.getHours();

    const hours: HourData[] = Array.from({ length: 24 }, (_, i) => {
      const hour = (startHour + i) % 24;
      const label = `${hour.toString().padStart(2, '0')}:00`;
      return { label, total: 0, transactionCount: 0 };
    });

    transactions.forEach(t => {
      const transactionDate = new Date(t.createdAt);
      // Calculate how many hours have passed since the business day started
      const hoursSinceStart = Math.floor((transactionDate.getTime() - businessDayStart.getTime()) / (1000 * 60 * 60));
      if (hoursSinceStart >= 0 && hoursSinceStart < 24) {
        hours[hoursSinceStart].total += t.total;
        hours[hoursSinceStart].transactionCount += 1;
      }
    });

    return hours;
  }, [transactions, settings, serverData]);

  // Calculate summary from data
  const summary = useMemo(() => {
    if (serverData?.summary) {
      return serverData.summary;
    }

    const totalSales = hourlyData.reduce((sum, h) => sum + h.total, 0);
    const totalTransactions = hourlyData.reduce((sum, h) => sum + h.transactionCount, 0);
    const peakHourData = hourlyData.reduce((max, h) => h.total > max.total ? h : max, hourlyData[0]);

    return {
      totalSales,
      totalTransactions,
      peakHour: peakHourData.label,
    };
  }, [hourlyData, serverData]);

  // No sales in the period → '—' peak hour and an empty-state plot instead of a blank chart
  const hasSales = useMemo(() => hourlyData.some(h => h.total > 0), [hourlyData]);

  return (
    <div className="bg-slate-800 p-6 rounded-lg">
      {/* Title with date if specified */}
      <div className="flex flex-wrap gap-2 justify-between items-center mb-4">
        <h3 className="text-xl font-bold text-slate-300">
          {t('hourlySalesChart.title')}
          {targetDate && (
            <span className="text-sm font-normal text-slate-400 ml-2">
              {formatDateOnly(targetDate.toISOString())}
            </span>
          )}
        </h3>

        {/* Summary badges */}
        <div className="flex gap-4">
          <div className="text-right">
            <p className="text-xs text-slate-400">{t('analytics.totalSales')}</p>
            <p className="text-lg font-bold text-white">{formatCurrency(summary.totalSales)}</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-slate-400">{t('analytics.peakHour')}</p>
            <p className="text-lg font-bold text-amber-400">{hasSales ? summary.peakHour : '—'}</p>
          </div>
        </div>
      </div>

      {hasSales ? (
      <div className="h-56 sm:h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={hourlyData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.grid} />
            <XAxis
              dataKey="label"
              stroke={CHART_THEME.axisText}
              tick={{ fill: CHART_THEME.axisText, fontSize: 12 }}
              tickFormatter={(label: string) => label.split(':')[0]}
              interval="preserveStartEnd"
            />
            <YAxis
              stroke={CHART_THEME.axisText}
              tick={{ fill: CHART_THEME.axisText, fontSize: 12 }}
              tickFormatter={(value: number) => formatCurrency(value)}
              width={70}
            />
            <Tooltip
              cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
              content={<HourlyTooltipContent />}
            />
            <Bar dataKey="total" radius={[4, 4, 0, 0]}>
              {hourlyData.map((hour) => (
                <Cell
                  key={hour.label}
                  fill={hour.label === summary.peakHour ? CHART_THEME.accent : CHART_THEME.secondary}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      ) : (
        // Same empty state as the heatmap: no sales in the period → message, not a blank plot
        <div className="h-56 sm:h-64 flex items-center justify-center">
          <p className="text-slate-500">{t('analytics.noData')}</p>
        </div>
      )}
    </div>
  );
};
