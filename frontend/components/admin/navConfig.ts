import type * as React from 'react';
import {
  DashboardIcon,
  TransactionsIcon,
  ReceiptsIcon,
  InvoicesIcon,
  ActivityIcon,
  DailyClosingIcon,
  AnalyticsIcon,
  InventoryIcon,
  ProductsIcon,
  CategoriesIcon,
  UsersIcon,
  CustomersIcon,
  TillsIcon,
  TablesIcon,
  SettingsIcon,
} from './icons';
import { ReceiptStatusBadge } from '../ReceiptStatusBadge';

export interface NavItem {
  path: string;
  labelKey: string;
  icon: React.FC;
  badge?: React.FC<{ collapsed?: boolean }>;
}

export interface NavSection {
  labelKey: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    labelKey: 'nav.sections.overview',
    items: [
      { path: '/', labelKey: 'navigation.dashboard', icon: DashboardIcon },
    ],
  },
  {
    labelKey: 'nav.sections.sales',
    items: [
      { path: '/transactions', labelKey: 'navigation.transactions', icon: TransactionsIcon },
      { path: '/receipts', labelKey: 'navigation.receipts', icon: ReceiptsIcon, badge: ReceiptStatusBadge },
      { path: '/invoices', labelKey: 'navigation.invoices', icon: InvoicesIcon },
      { path: '/activity', labelKey: 'navigation.activity', icon: ActivityIcon },
      { path: '/daily-closings', labelKey: 'navigation.dailyClosingSummary', icon: DailyClosingIcon },
    ],
  },
  {
    labelKey: 'nav.sections.reports',
    items: [
      { path: '/analytics', labelKey: 'navigation.analytics', icon: AnalyticsIcon },
    ],
  },
  {
    labelKey: 'nav.sections.inventory',
    items: [
      { path: '/inventory', labelKey: 'navigation.inventoryHub', icon: InventoryIcon },
    ],
  },
  {
    labelKey: 'nav.sections.catalog',
    items: [
      { path: '/products', labelKey: 'navigation.products', icon: ProductsIcon },
      { path: '/categories', labelKey: 'navigation.categories', icon: CategoriesIcon },
    ],
  },
  {
    labelKey: 'nav.sections.people',
    items: [
      { path: '/users', labelKey: 'navigation.users', icon: UsersIcon },
      { path: '/customers', labelKey: 'navigation.customers', icon: CustomersIcon },
    ],
  },
  {
    labelKey: 'nav.sections.venue',
    items: [
      { path: '/tills', labelKey: 'navigation.tills', icon: TillsIcon },
      { path: '/tables', labelKey: 'navigation.tables', icon: TablesIcon },
    ],
  },
  {
    labelKey: 'nav.sections.settings',
    items: [
      { path: '/settings', labelKey: 'navigation.settings', icon: SettingsIcon },
    ],
  },
];
