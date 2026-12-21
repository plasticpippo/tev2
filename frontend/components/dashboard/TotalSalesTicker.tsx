import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import type { Transaction, Settings } from '@shared/types';
import { getBusinessDayStart, isWithinBusinessDay, getBusinessDayRangeForDate, getCurrentBusinessDayLabel } from '../../utils/time';
import { addMoney, roundMoney, formatMoney } from '../../utils/money';
import { normalizePaymentMethod } from '../../utils/formatting';

const StatCard: React.FC<{ title: string; value: string; color: string }> = ({ title, value, color }) => (
    <div className="bg-slate-800 p-4 rounded-lg text-center">
        <p className="text-sm text-slate-400">{title}</p>
        <p className={`text-3xl font-bold ${color}`}>{value}</p>
    </div>
);

const addDays = (date: Date, days: number): Date => {
    const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    result.setDate(result.getDate() + days);
    return result;
};

export const TotalSalesTicker: React.FC<{ transactions: Transaction[], settings: Settings }> = ({ transactions, settings }) => {
    const { t } = useTranslation('admin');
    // null means "live": the current, still-open business day.
    const [selectedDay, setSelectedDay] = useState<Date | null>(null);
    const todayLabel = getCurrentBusinessDayLabel(settings);
    const isLiveDay = selectedDay === null;
    const displayedDay = selectedDay ?? todayLabel;

    const goToPreviousDay = () => setSelectedDay(addDays(displayedDay, -1));

    const goToNextDay = () => {
        if (isLiveDay) return;
        const next = addDays(selectedDay, 1);
        // Landing back on the current label returns to the live view.
        setSelectedDay(next >= todayLabel ? null : next);
    };

    const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (!e.target.value) return;
        const picked = new Date(e.target.value + 'T00:00:00');
        if (isNaN(picked.getTime())) return;
        setSelectedDay(picked >= todayLabel ? null : picked);
    };

  const dailyStats = useMemo(() => {
    let dayTransactions: Transaction[];
    if (selectedDay) {
      // A past business day is the fixed window [cutoff, cutoff + 1 day).
      const { start, end } = getBusinessDayRangeForDate(selectedDay, settings);
      dayTransactions = transactions.filter(t => {
        const createdAt = new Date(t.createdAt);
        return createdAt >= start && createdAt < end && t.status !== 'voided';
      });
    } else {
      const businessDayStart = getBusinessDayStart(settings);
      dayTransactions = transactions.filter(t => isWithinBusinessDay(t.createdAt, businessDayStart) && t.status !== 'voided');
    }

    // Stored subtotal/tax are the discount-scaled paid split, so
    // subtotal + tax + tip equals the stored total (paid net); the
    // discount is already baked in. netSales = sum of totals.
    const grossSales = roundMoney(dayTransactions.reduce((sum, t) => {
      const paidTotal = addMoney(addMoney(t.subtotal, t.tax), t.tip);
      return addMoney(sum, paidTotal);
    }, 0));
    // totalDiscounts is informational only — NOT subtracted below.
    const totalDiscounts = roundMoney(dayTransactions.reduce((sum, t) => addMoney(sum, t.discount || 0), 0));
    // netSales = actual paid revenue (stored total, discount already applied)
    const netSales = roundMoney(dayTransactions.reduce((sum, t) => addMoney(sum, t.total), 0));
        const totalSubtotal = roundMoney(dayTransactions.reduce((sum, t) => addMoney(sum, t.subtotal), 0));
        const totalTax = roundMoney(dayTransactions.reduce((sum, t) => addMoney(sum, t.tax), 0));
        const totalTips = roundMoney(dayTransactions.reduce((sum, t) => addMoney(sum, t.tip), 0));

        const { totalCash, totalCard } = dayTransactions.reduce((acc, t) => {
            const method = normalizePaymentMethod(t.paymentMethod);
            if (method === 'Cash') {
                acc.totalCash = addMoney(acc.totalCash, t.total);
            } else if (method === 'Card') {
                acc.totalCard = addMoney(acc.totalCard, t.total);
            }
            return acc;
        }, { totalCash: 0, totalCard: 0 });

        return {
            grossSales: roundMoney(grossSales),
            netSales: roundMoney(netSales),
            totalDiscounts: roundMoney(totalDiscounts),
            totalSubtotal: roundMoney(totalSubtotal),
            totalTax: roundMoney(totalTax),
            totalTips: roundMoney(totalTips),
            totalCash: roundMoney(totalCash),
            totalCard: roundMoney(totalCard)
        };
    }, [transactions, settings, selectedDay]);

    const pastRange = selectedDay ? getBusinessDayRangeForDate(selectedDay, settings) : null;

    return (
        <div className="flex-shrink-0 bg-slate-900 p-4 rounded-lg">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <div className="min-w-0">
                    <h2 className="text-xl font-bold text-slate-300">
                        {isLiveDay ? t('dashboard.currentBusinessDaySales') : t('dashboard.businessDaySales')}
                    </h2>
                    {pastRange && selectedDay && (
                        <p className="text-sm text-slate-400">
                            {format(selectedDay, 'EEE d MMM yyyy')} · {t('dashboard.businessDayWindow', {
                                start: format(pastRange.start, 'd MMM HH:mm'),
                                end: format(pastRange.end, 'd MMM HH:mm'),
                            })}
                        </p>
                    )}
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={goToPreviousDay}
                        aria-label={t('dashboard.previousDay')}
                        className="p-2 min-h-11 min-w-11 flex items-center justify-center bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-md border border-slate-700 transition"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                        </svg>
                    </button>
                    <input
                        type="date"
                        value={format(displayedDay, 'yyyy-MM-dd')}
                        max={format(todayLabel, 'yyyy-MM-dd')}
                        onChange={handleDateChange}
                        aria-label={t('dashboard.selectBusinessDay')}
                        className="px-3 py-2 min-h-11 bg-slate-800 border border-slate-700 rounded-md text-white text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <button
                        type="button"
                        onClick={goToNextDay}
                        disabled={isLiveDay}
                        aria-label={t('dashboard.nextDay')}
                        className="p-2 min-h-11 min-w-11 flex items-center justify-center bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-md border border-slate-700 transition disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                        </svg>
                    </button>
                    {!isLiveDay && (
                        <button
                            type="button"
                            onClick={() => setSelectedDay(null)}
                            className="px-3 py-2 min-h-11 bg-amber-600 hover:bg-amber-500 text-white text-sm font-medium rounded-md transition"
                        >
                            {t('dashboard.backToToday')}
                        </button>
                    )}
                </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard title={t('dashboard.grossSales')} value={formatMoney(dailyStats.grossSales)} color="text-green-400" />
                <StatCard title={t('dashboard.totalDiscounts')} value={formatMoney(dailyStats.totalDiscounts)} color="text-purple-400" />
                <StatCard title={t('dashboard.netSales')} value={formatMoney(dailyStats.netSales)} color="text-sky-400" />
                <StatCard title={t('dashboard.netExcludingVat')} value={formatMoney(dailyStats.totalSubtotal)} color="text-emerald-400" />
                <StatCard title={t('dashboard.totalCash')} value={formatMoney(dailyStats.totalCash)} color="text-green-400" />
                <StatCard title={t('dashboard.totalCard')} value={formatMoney(dailyStats.totalCard)} color="text-green-400" />
                <StatCard title={t('dashboard.totalTax')} value={formatMoney(dailyStats.totalTax)} color="text-slate-300" />
                <StatCard title={t('dashboard.totalTips')} value={formatMoney(dailyStats.totalTips)} color="text-amber-400" />
            </div>
        </div>
    );
};
