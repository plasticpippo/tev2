import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend,
} from 'recharts';
import { formatCurrency, formatPercent } from '../../utils/formatting';
import { CHART_THEME } from './chartTheme';

interface HourlyDataPoint {
  hour: string;
  total: number;
  transactionCount: number;
  averageTransaction: number;
}

interface HourlySalesResult {
  date: string;
  businessDayStart: string;
  businessDayEnd: string;
  hourlyData: HourlyDataPoint[];
  summary: {
    totalSales: number;
    totalTransactions: number;
    peakHour: string;
    peakHourTotal: number;
    averageHourly: number;
  };
}

interface ComparisonResult {
  period1: HourlySalesResult;
  period2: HourlySalesResult;
  comparison: {
    hourlyDifferences: {
      hour: string;
      difference: number;
      percentChange: number;
    }[];
    summaryDifference: {
      totalSalesDifference: number;
      totalSalesPercentChange: number;
      transactionCountDifference: number;
      transactionCountPercentChange: number;
    };
  };
}

interface ComparisonChartProps {
  data: ComparisonResult;
}

export const ComparisonChart: React.FC<ComparisonChartProps> = ({ data }) => {
  const { t } = useTranslation('admin');

  const series = useMemo(() => {
    return data.period1.hourlyData.map((hour1, index) => ({
      hour: hour1.hour,
      period1: hour1.total,
      period2: data.period2.hourlyData[index]?.total ?? 0,
      percentChange: data.comparison.hourlyDifferences[index]?.percentChange ?? 0,
    }));
  }, [data]);

  return (
    <div className="bg-slate-800 p-6 rounded-lg">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-4 mb-6">
        <div className="bg-slate-700 p-4 rounded-lg">
          <h4 className="text-sm text-slate-400">{data.period1.date}</h4>
          <p className="text-2xl font-bold text-white">
            {formatCurrency(data.period1.summary.totalSales)}
          </p>
          <p className="text-sm text-slate-400">
            {data.period1.summary.totalTransactions} {t('analytics.transactions')}
          </p>
        </div>
        <div className="bg-slate-700 p-4 rounded-lg">
          <h4 className="text-sm text-slate-400">{data.period2.date}</h4>
          <p className="text-2xl font-bold text-white">
            {formatCurrency(data.period2.summary.totalSales)}
          </p>
          <p className="text-sm text-slate-400">
            {data.period2.summary.totalTransactions} {t('analytics.transactions')}
          </p>
        </div>
      </div>

      {/* Difference Summary */}
      <div className={`p-4 rounded-lg mb-6 ${
        data.comparison.summaryDifference.totalSalesDifference >= 0
          ? 'bg-green-900/30 border border-green-700'
          : 'bg-red-900/30 border border-red-700'
      }`}>
        <div className="flex justify-between items-center">
          <span className="text-slate-300">{t('analytics.difference')}</span>
          <span className={`text-xl font-bold ${
            data.comparison.summaryDifference.totalSalesDifference >= 0
              ? 'text-green-400'
              : 'text-red-400'
          }`}>
            {data.comparison.summaryDifference.totalSalesDifference >= 0 ? '+' : '−'}
            {formatCurrency(Math.abs(data.comparison.summaryDifference.totalSalesDifference))}
            {/* A30: growth from a zero baseline is undefined — show '—' */}
            {data.period2.summary.totalSales === 0 ? ' (—)' : ` (${
              data.comparison.summaryDifference.totalSalesPercentChange >= 0 ? '+' : ''
            }${formatPercent(data.comparison.summaryDifference.totalSalesPercentChange)})`}
          </span>
        </div>
      </div>

      {/* Hourly Comparison Chart */}
      <h3 className="text-xl font-bold text-slate-300 mb-4">{t('analytics.hourlyComparison')}</h3>
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={series} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.grid} />
            <XAxis
              dataKey="hour"
              stroke={CHART_THEME.axisText}
              tick={{ fill: CHART_THEME.axisText, fontSize: 11 }}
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
              contentStyle={CHART_THEME.tooltipStyle}
              formatter={(value: number | string) => formatCurrency(Number(value))}
              labelFormatter={(label: string) => {
                const entry = series.find((s) => s.hour === label);
                // Skip the delta when there is no baseline hour to compare against.
                if (!entry || entry.period2 === 0) return label;
                const sign = entry.percentChange >= 0 ? '+' : '';
                return `${label} (${sign}${formatPercent(entry.percentChange, 0)})`;
              }}
            />
            <Legend
              formatter={(value: string) => <span style={{ color: CHART_THEME.axisText }}>{value}</span>}
            />
            <Bar name={data.period1.date} dataKey="period1" fill="#0ea5e9" radius={[3, 3, 0, 0]} />
            <Bar name={data.period2.date} dataKey="period2" fill={CHART_THEME.accent} radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};
