import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Transaction, Tab, StockItem, Settings } from '@shared/types';
import { getBusinessDayStart, isWithinBusinessDay } from '../../utils/time';

interface KpiCardsProps {
  transactions: Transaction[];
  tabs: Tab[];
  stockItems: StockItem[];
  settings: Settings;
}

const KpiCard: React.FC<{ label: string; value: string; tone: 'neutral' | 'positive' | 'warning' }> = ({ label, value, tone }) => (
  <div className="bg-slate-800 p-4 rounded-lg">
    <p className="text-sm text-slate-400">{label}</p>
    <p className={`text-2xl md:text-3xl font-bold mt-1 ${tone === 'positive' ? 'text-green-400' : tone === 'warning' ? 'text-red-400' : 'text-amber-400'}`}>
      {value}
    </p>
  </div>
);

export const KpiCards: React.FC<KpiCardsProps> = ({ transactions, tabs, stockItems, settings }) => {
  const { t } = useTranslation('admin');

  const stats = useMemo(() => {
    const businessDayStart = getBusinessDayStart(settings);
    const transactionsToday = transactions.filter(
      (tr) => isWithinBusinessDay(tr.createdAt, businessDayStart) && tr.status !== 'voided'
    ).length;
    const openTabs = tabs.length;
    const outOfStock = stockItems.filter((si) => si.quantity <= 0).length;
    return { transactionsToday, openTabs, outOfStock };
  }, [transactions, tabs, stockItems, settings]);

  return (
    // The query container must be a wrapper: an element cannot size-query itself,
    // so `@container` + `@sm:` on one div never matched and the cards stacked.
    <div className="@container">
      <div className="grid grid-cols-1 @sm:grid-cols-3 gap-4">
        <KpiCard label={t('dashboard.kpis.transactionsToday')} value={String(stats.transactionsToday)} tone="neutral" />
        <KpiCard label={t('dashboard.kpis.openTabs')} value={String(stats.openTabs)} tone="neutral" />
        <KpiCard
          label={t('dashboard.kpis.outOfStock')}
          value={String(stats.outOfStock)}
          tone={stats.outOfStock > 0 ? 'warning' : 'positive'}
        />
      </div>
    </div>
  );
};
