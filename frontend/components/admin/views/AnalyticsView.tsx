import React from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router-dom';
import { AdminTabs } from '../../ui/AdminTabs';

export const AnalyticsView: React.FC = () => {
  const { t } = useTranslation('admin');
  return (
    <div>
      <AdminTabs
        tabs={[
          { to: '/analytics', label: t('analytics.tabs.sales'), end: true },
          { to: '/analytics/profit', label: t('navigation.profitAnalytics') },
          { to: '/analytics/consumption', label: t('navigation.itemisedConsumption') },
        ]}
      />
      <Outlet />
    </div>
  );
};
