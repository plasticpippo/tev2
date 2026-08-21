import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid,
} from 'recharts';
import type { Transaction } from '../@shared/types';
import { formatCurrency } from '../../utils/formatting';
import { CHART_THEME } from './chartTheme';

interface SalesTrendChartProps {
    transactions: Transaction[];
    dateRange: 'week' | 'month' | 'year';
}

export const SalesTrendChart: React.FC<SalesTrendChartProps> = ({ transactions, dateRange }) => {
    const { t, i18n: { language } } = useTranslation();

    const locale = language.startsWith('it') ? 'it-IT' : language.startsWith('en') ? 'en-GB' : 'en-GB';

    const trendData = useMemo(() => {
        const dataMap = new Map<string, number>();
        const now = new Date();

        if (dateRange === 'year') {
            // Group transactions by month (YYYY-MM)
            transactions.forEach(t => {
                const date = new Date(t.createdAt);
                const key = `${date.getFullYear()}-${String(date.getMonth()).padStart(2, '0')}`;
                const currentTotal = dataMap.get(key) || 0;
                dataMap.set(key, currentTotal + t.total);
            });

            // Generate labels and data for the last 12 months to ensure no gaps
            const result = [];
            for (let i = 11; i >= 0; i--) {
                const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
                const key = `${d.getFullYear()}-${String(d.getMonth()).padStart(2, '0')}`;
                const label = d.toLocaleDateString(locale, { month: 'short', year: '2-digit' });
                result.push({ label, total: dataMap.get(key) || 0 });
            }
            return result;
        } else { // 'week' or 'month' - group by day
            const localDateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

            transactions.forEach(t => {
                const date = new Date(t.createdAt);
                const key = localDateKey(date);
                const currentTotal = dataMap.get(key) || 0;
                dataMap.set(key, currentTotal + t.total);
            });

            const days = dateRange === 'week' ? 7 : 30;
            const result = [];
            for (let i = days - 1; i >= 0; i--) {
                const d = new Date();
                d.setDate(now.getDate() - i);
                const key = localDateKey(d);
                const label = d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
                result.push({ label, total: dataMap.get(key) || 0 });
            }
            return result;
        }
    }, [transactions, dateRange, locale]);

    const dateRangeKey = dateRange === 'week' ? 'last7Days' : dateRange === 'month' ? 'last30Days' : 'last12Months';
    const title = t('salesTrendChart.title', { dateRange: t(`dateTime.${dateRangeKey}`) });

    return (
        <div className="bg-slate-800 p-6 rounded-lg">
            <h3 className="text-xl font-bold text-slate-300 mb-4">{title}</h3>
            <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={trendData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                        <defs>
                            <linearGradient id="salesTrendFill" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={CHART_THEME.accent} stopOpacity={0.4} />
                                <stop offset="95%" stopColor={CHART_THEME.accent} stopOpacity={0.05} />
                            </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.grid} />
                        <XAxis
                            dataKey="label"
                            stroke={CHART_THEME.axisText}
                            tick={{ fill: CHART_THEME.axisText, fontSize: 12 }}
                            interval="preserveStartEnd"
                            minTickGap={16}
                        />
                        <YAxis
                            stroke={CHART_THEME.axisText}
                            tick={{ fill: CHART_THEME.axisText, fontSize: 12 }}
                            tickFormatter={(value: number) => formatCurrency(value)}
                            width={70}
                        />
                        <Tooltip
                            contentStyle={CHART_THEME.tooltipStyle}
                            formatter={(value: number | string) => [formatCurrency(Number(value)), t('analytics.totalSales', { defaultValue: 'Total' })]}
                        />
                        <Area
                            type="monotone"
                            dataKey="total"
                            stroke={CHART_THEME.accent}
                            strokeWidth={2}
                            fill="url(#salesTrendFill)"
                        />
                    </AreaChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
};
