# Phase 2 — Hubs + Settings Page

**Outcome:** The nav actually drops to 14 destinations. Analytics + Profit + Itemised Consumption merge into one **Analytics** hub (tabs); the 6 inventory views merge into one **Inventory** hub (tabs); Settings becomes a real page with a left sub-nav instead of a "modal" with vestigial props. All tabs are URL-addressable (`#/analytics/profit`, `#/inventory/counts`).

## 1. `frontend/components/ui/AdminTabs.tsx` — NavLink tabs, deep-linkable

```tsx
import React from 'react';
import { NavLink } from 'react-router-dom';

export interface AdminTabItem {
  to: string;
  label: string;
  end?: boolean;
}

export const AdminTabs: React.FC<{ tabs: AdminTabItem[] }> = ({ tabs }) => (
  <div className="flex border-b border-slate-700 mb-6 overflow-x-auto" role="tablist">
    {tabs.map((tab) => (
      <NavLink
        key={tab.to}
        to={tab.to}
        end={tab.end}
        role="tab"
        className={({ isActive }) =>
          `px-4 py-3 min-h-11 font-semibold whitespace-nowrap border-b-2 transition
           ${isActive ? 'border-amber-500 text-amber-400' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
      >
        {tab.label}
      </NavLink>
    ))}
  </div>
);
```

## 2. `frontend/components/admin/views/AnalyticsView.tsx` — 3 existing panels become tabs

```tsx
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
```

Routes in `admin/AdminPanel.tsx` (data props flow through the hub element):

```tsx
<Route path="/analytics" element={
  <AnalyticsView products={products} categories={categories} transactions={transactions}
                settings={settings} stockItems={stockItems} />
}>
  <Route index element={<AnalyticsPanel transactions={transactions} products={products}
                                        categories={categories} settings={settings} />} />
  <Route path="profit" element={<ProfitAnalyticsPanel />} />
  <Route path="consumption" element={<ItemisedConsumptionPanel categories={categories}
                                                               stockItems={stockItems} />} />
</Route>
```

Tab labels reuse existing `navigation.*` i18n keys — no re-translation needed.

## 3. `frontend/components/admin/views/InventoryView.tsx` — same pattern, 6 tabs

```tsx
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
```

Child routes: `index → StockItemManagement`, `adjustments → InventoryManagement`, `costs → CostManagementPanel`, `counts → InventoryCountPanel`, `variance → VarianceReportPanel`, `audit → InventoryAuditPanel`. Each keeps its current props (`stockItems`, `products`, `categories`, `currentUser`, `onDataUpdate`).

## 4. `frontend/components/admin/views/SettingsView.tsx` — replaces `SettingsModal.tsx`

Left vertical sub-nav (the 7 horizontal tabs currently overflow on mobile) + nested routes:

```tsx
import React from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, Navigate, Route, Routes } from 'react-router-dom';
import type { Settings } from '@shared/types';
import { GeneralSettingsView } from './GeneralSettingsView';
import { BusinessDaySettings } from '../../BusinessDaySettings';
import { TaxSettings } from '../../TaxSettings';
import { ReceiptSettings } from '../../ReceiptSettings';
import { EmailSettings } from '../../EmailSettings';
import { BackupSettings } from '../../settings/backup/BackupSettings';

interface SettingsViewProps {
  settings: Settings;
  onUpdate: (settings: Settings) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ settings, onUpdate }) => {
  const { t } = useTranslation('admin');

  const handleTaxUpdate = (tax: Settings['tax']) => onUpdate({ ...settings, tax });
  const handleBusinessDayUpdate = (businessDay: Settings['businessDay']) => onUpdate({ ...settings, businessDay });
  const handleEmailUpdate = (email: Settings['email']) => onUpdate({ ...settings, email });
  const handleReceiptUpdate = (receipt: Settings['receiptFromPaymentModal']) => onUpdate({ ...settings, receiptFromPaymentModal: receipt });
  const handleBusinessInfoUpdate = (business: Settings['business']) => onUpdate({ ...settings, business });

  const sections = [
    { key: 'general', label: t('settings.sections.general') },
    { key: 'business-day', label: t('settings.tabs.businessDay') },
    { key: 'tax', label: t('settings.tabs.tax') },
    { key: 'receipt', label: t('settings.tabs.receipt') },
    { key: 'email', label: t('settings.tabs.email') },
    { key: 'backup', label: t('settings.tabs.backup') },
  ];

  return (
    <div className="flex flex-col md:flex-row gap-6 h-full">
      <nav className="md:w-56 shrink-0 flex md:flex-col gap-1 overflow-x-auto">
        {sections.map((s) => (
          <NavLink key={s.key} to={`/settings/${s.key}`}
            className={({ isActive }) =>
              `px-4 py-3 min-h-11 rounded-md font-semibold whitespace-nowrap transition
               ${isActive ? 'bg-amber-600 text-white' : 'hover:bg-slate-700 text-slate-300'}`}>
            {s.label}
          </NavLink>
        ))}
      </nav>
      <div className="flex-grow overflow-y-auto min-w-0">
        <Routes>
          <Route index element={<Navigate to="general" replace />} />
          <Route path="general" element={
            <GeneralSettingsView settings={settings} onBusinessInfoUpdate={handleBusinessInfoUpdate} />
          } />
          <Route path="business-day" element={
            <BusinessDaySettings settings={settings.businessDay} onUpdate={handleBusinessDayUpdate} />
          } />
          <Route path="tax" element={<TaxSettings settings={settings.tax} onUpdate={handleTaxUpdate} />} />
          <Route path="receipt" element={
            <ReceiptSettings settings={settings.receiptFromPaymentModal} onUpdate={handleReceiptUpdate} />
          } />
          <Route path="email" element={<EmailSettings settings={settings.email} onUpdate={handleEmailUpdate} />} />
          <Route path="backup" element={<BackupSettings />} />
          <Route path="*" element={<Navigate to="general" replace />} />
        </Routes>
      </div>
    </div>
  );
};
```

Note: `SettingsView` uses a nested `<Routes>` (relative) so it can live as the `/settings` element without a layout route wrapper.

### `GeneralSettingsView.tsx` — merges Language + Business Info

One "General" section instead of two thin tabs: renders `LanguageSettings` on top and `BusinessInfoSettings` below, separated by a section heading. `SettingsModal.tsx` and its vestigial `isOpen`/`onClose` props are **deleted**; the `handleSettingsUpdate` logic moves to `AdminPanel` (unchanged from Phase 1).

## 5. Verification

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
```
Manual: `#/analytics/profit` and `#/inventory/counts` deep-links work; tabs highlight correctly; every settings sub-page saves; no `SettingsModal` imports remain (`git grep SettingsModal` returns only the deleted-file history).
