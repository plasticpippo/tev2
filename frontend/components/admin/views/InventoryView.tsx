import React from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router-dom';
import { AdminTabs } from '../../ui/AdminTabs';

export const InventoryView: React.FC = () => {
  const { t } = useTranslation('admin');
  return (
    <div>
      <AdminTabs
        tabs={[
          { to: '/inventory', label: t('inventory.tabs.stock'), end: true },
          { to: '/inventory/adjustments', label: t('inventory.tabs.adjustments') },
          { to: '/inventory/costs', label: t('inventory.tabs.costs') },
          { to: '/inventory/counts', label: t('inventory.tabs.counts') },
          { to: '/inventory/variance', label: t('inventory.tabs.variance') },
          { to: '/inventory/audit', label: t('inventory.tabs.audit') },
        ]}
      />
      <Outlet />
    </div>
  );
};
