# Phase 1 — Dependencies + New Admin Shell

**Outcome:** Admin panel gets a `HashRouter` (deep-linkable URLs, working back/forward), a sectioned sidebar (14 destinations, 8 labeled sections), lazy-loaded views. Props interface unchanged, so `MainPOSInterface.tsx` only updates its import path.

## 1. Dependencies

```bash
npm i -w frontend react-router-dom@^6 recharts@^2
```

- `react-router-dom` v6 (React 18 compatible). We use a **`HashRouter` scoped inside AdminPanel** — zero nginx config changes (the SPA is served at `/` by nginx; hash routing needs no fallback rules).
- `recharts` v2 is installed now but only used in Phase 5. Routes are lazy-loaded, so the chart bundle only loads on the Analytics view.

## 2. `frontend/components/admin/icons.tsx`

Move all ~20 inline SVG icon components (`DashboardIcon`, `AnalyticsIcon`, `TransactionsIcon`, `ActivityIcon`, `DailyClosingIcon`, `ProductsIcon`, `CategoriesIcon`, `StockItemsIcon`, `InventoryIcon`, `ProfitIcon`, `CostIcon`, `VarianceIcon`, `InventoryCountIcon`, `AuditIcon`, `UsersIcon`, `TillsIcon`, `TablesIcon`, `ItemisedIcon`, `ReceiptsIcon`, `SettingsIcon`) out of the old `AdminPanel.tsx` **unchanged**, exported. Add a distinct `CustomersIcon` (Users and Customers currently share the same `UsersIcon` — a real usability complaint), e.g. the Heroicons "user-circle" outline path:

```tsx
export const CustomersIcon = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
      d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
  </svg>
);
```

## 3. `frontend/components/admin/navConfig.ts`

```ts
import type * as React from 'react';
import {
  DashboardIcon, TransactionsIcon, ReceiptsIcon, ActivityIcon, DailyClosingIcon,
  AnalyticsIcon, InventoryIcon, ProductsIcon, CategoriesIcon, UsersIcon,
  CustomersIcon, TillsIcon, TablesIcon, SettingsIcon,
} from './icons';
import { ReceiptStatusBadge } from '../ReceiptStatusBadge';

export interface NavItem {
  path: string;              // '/transactions'
  labelKey: string;          // existing i18n key — no re-translation needed
  icon: React.FC;
  badge?: React.FC<{ collapsed?: boolean }>;
}

export interface NavSection {
  labelKey: string;          // 'nav.sections.sales'
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  { labelKey: 'nav.sections.overview', items: [
    { path: '/',               labelKey: 'navigation.dashboard', icon: DashboardIcon } ]},
  { labelKey: 'nav.sections.sales', items: [
    { path: '/transactions',   labelKey: 'navigation.transactions', icon: TransactionsIcon },
    { path: '/receipts',       labelKey: 'navigation.receipts', icon: ReceiptsIcon, badge: ReceiptStatusBadge },
    { path: '/activity',       labelKey: 'navigation.activity', icon: ActivityIcon },
    { path: '/daily-closings', labelKey: 'navigation.dailyClosingSummary', icon: DailyClosingIcon } ]},
  { labelKey: 'nav.sections.reports', items: [
    { path: '/analytics',      labelKey: 'navigation.analytics', icon: AnalyticsIcon } ]},
  { labelKey: 'nav.sections.inventory', items: [
    { path: '/inventory',      labelKey: 'navigation.inventoryHub', icon: InventoryIcon } ]},
  { labelKey: 'nav.sections.catalog', items: [
    { path: '/products',       labelKey: 'navigation.products', icon: ProductsIcon },
    { path: '/categories',     labelKey: 'navigation.categories', icon: CategoriesIcon } ]},
  { labelKey: 'nav.sections.people', items: [
    { path: '/users',          labelKey: 'navigation.users', icon: UsersIcon },
    { path: '/customers',      labelKey: 'navigation.customers', icon: CustomersIcon } ]},
  { labelKey: 'nav.sections.venue', items: [
    { path: '/tills',          labelKey: 'navigation.tills', icon: TillsIcon },
    { path: '/tables',         labelKey: 'navigation.tables', icon: TablesIcon } ]},
  { labelKey: 'nav.sections.settings', items: [
    { path: '/settings',       labelKey: 'navigation.settings', icon: SettingsIcon } ]},
];
```

## 4. Rewritten `frontend/components/admin/AdminPanel.tsx`

Keeps the **exact same props interface** (`AdminPanelProps` unchanged → `MainPOSInterface.tsx` needs zero prop changes, only the import path). Views lazy-loaded:

```tsx
import React, { useState, Suspense, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import { HashRouter, Routes, Route, Navigate, NavLink } from 'react-router-dom';
import { NAV_SECTIONS } from './navConfig';
import * as settingApi from '../../services/settingService';
import { ManagerDashboard } from '../ManagerDashboard';
// lazy views:
const TransactionHistory = lazy(() => import('../TransactionHistory').then(m => ({ default: m.TransactionHistory })));
const ReceiptManagement  = lazy(() => import('../ReceiptManagement').then(m => ({ default: m.ReceiptManagement })));
// ... one lazy import per view
```

Shell (header / mobile drawer / collapse behavior unchanged from old implementation):

```tsx
<HashRouter>
  <div className="w-screen h-screen bg-slate-800 text-white flex flex-col min-w-[320px]">
    {/* header — unchanged: hamburger, title, loggedInAs, Switch to POS, Logout */}
    <div className="flex-grow flex overflow-hidden relative">
      {/* mobile backdrop — unchanged */}
      <nav className={/* unchanged collapse/drawer classes */}>
        {/* mobile title + close button — unchanged */}
        {/* collapse toggle — unchanged */}
        {NAV_SECTIONS.map((section) => (
          <div key={section.labelKey}>
            {!sidebarCollapsed && (
              <p className="pt-4 pb-1 px-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                {t(section.labelKey)}
              </p>
            )}
            {section.items.map((item) => (
              <NavLink key={item.path} to={item.path} end={item.path === '/'}
                onClick={() => setSidebarOpen(false)} title={t(item.labelKey)}
                className={({ isActive }) =>
                  `w-full text-left p-3 rounded-md font-semibold transition flex items-center gap-3 mt-1
                   ${isActive ? 'bg-amber-600 text-white' : 'hover:bg-slate-700'}`}>
                <span className="flex-shrink-0 relative">
                  <item.icon />
                  {item.badge && <item.badge collapsed={sidebarCollapsed} />}
                </span>
                {!sidebarCollapsed && <span className="truncate flex-1">{t(item.labelKey)}</span>}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <main className="flex-grow p-4 md:p-6 bg-slate-900 flex flex-col overflow-y-auto">
        <Suspense fallback={<div className="flex items-center justify-center h-full text-slate-400">{t('common.loading')}</div>}>
          <Routes>
            <Route path="/" element={<ManagerDashboard transactions={transactions} tabs={tabs} users={users} tills={tills} settings={settings} currentUser={currentUser} />} />
            <Route path="/transactions" element={<TransactionHistory transactions={transactions} users={users} tills={tills} settings={settings} onDataUpdate={onDataUpdate} />} />
            <Route path="/receipts" element={<ReceiptManagement onDataUpdate={onDataUpdate} />} />
            <Route path="/activity" element={<OrderActivityHistory logs={orderActivityLogs} />} />
            <Route path="/daily-closings" element={<DailyClosingSummaryView currentUserRole={currentUser.role} />} />
            <Route path="/analytics" element={<AnalyticsPanel ... />} />          {/* Phase 2 turns this into a hub */}
            <Route path="/inventory" element={<StockItemManagement ... />} />     {/* Phase 2 turns this into a hub */}
            <Route path="/products" element={<ProductManagement ... />} />
            <Route path="/categories" element={<CategoryManagement ... />} />
            <Route path="/users" element={<UserManagement ... />} />
            <Route path="/customers" element={<CustomerManagement onDataUpdate={onDataUpdate} />} />
            <Route path="/tills" element={<TillManagement ... />} />
            <Route path="/tables" element={
              <TableErrorBoundary><TableProvider><TableManagement /></TableProvider></TableErrorBoundary>
            } />
            <Route path="/settings" element={<SettingsView settings={settings} onUpdate={handleSettingsUpdate} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  </div>
</HashRouter>
```

Route props are exactly today's props (products/categories/users/tills/settings/transactions/tabs/stockItems/orderActivityLogs/taxRates/onDataUpdate/onAssignDevice/assignedTillId/currentUser). `handleSettingsUpdate` unchanged:

```tsx
const handleSettingsUpdate = async (newSettings: Settings) => {
  await settingApi.saveSettings(newSettings);
  onDataUpdate();
};
```

In Phase 1 (before Phase 2 hubs exist), `/analytics` mounts `AnalyticsPanel` directly, `/inventory` mounts `StockItemManagement` directly, and `/settings` mounts the existing `SettingsModal` with `isOpen={true} onClose={() => {}}` — same behavior as the old switch.

## 5. Companion changes

- **`ReceiptManagement.tsx`:** replace the `onNavigateToCustomer` prop with an internal `useNavigate()` call (`navigate('/customers')`) — it now renders inside the router context.
- **`MainPOSInterface.tsx`:** update the `AdminPanel` import path to `./admin/AdminPanel`.
- Old `frontend/components/AdminPanel.tsx` is **deleted** (replaced by `admin/AdminPanel.tsx`). This also removes the dead `sidebarCollapsed ? 'lg:ml-0' : 'lg:ml-0'` conditional and the misindented switch.
- i18n: add `nav.sections.*` keys (en/it) now — the sidebar needs them immediately (see `07-i18n-testing-rollout.md` for the full key list; section keys are the Phase 1 subset).

## 6. Verification

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
```
Manual: login as admin, open panel, navigate all 14 destinations, test browser back/forward, deep-link reload on `#/receipts`, sidebar collapse, mobile drawer.
