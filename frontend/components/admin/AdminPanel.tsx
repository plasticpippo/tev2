import React, { useState, Suspense, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import { HashRouter, Routes, Route, Navigate, NavLink, Link } from 'react-router-dom';
import type { User, Product, Category, Settings, Transaction, Till, StockItem, StockAdjustment, OrderActivityLog, Tab, TaxRate } from '../../../shared/types';
import { NAV_SECTIONS } from './navConfig';
import { DashboardView } from './views/DashboardView';
import { AnalyticsView } from './views/AnalyticsView';
import { InventoryView } from './views/InventoryView';
import { SettingsView } from './views/SettingsView';
import { GeneralSettingsView } from './views/GeneralSettingsView';
import { SecuritySettingsView } from './views/SecuritySettingsView';
import { BusinessDaySettings } from '../BusinessDaySettings';
import { TaxSettings } from '../TaxSettings';
import { ReceiptSettings } from '../ReceiptSettings';
import { EmailSettings } from '../EmailSettings';
import { BackupSettings } from '../settings/backup';
import { DevicesSettings } from './views/DevicesSettings';
import { TableProvider } from '../TableContext';
import TableErrorBoundary from '../TableErrorBoundary';
import { EmptyState } from '../ui/EmptyState';
import * as settingApi from '../../services/settingService';

const TransactionHistory = lazy(() => import('../TransactionHistory').then(m => ({ default: m.TransactionHistory })));
const ReceiptManagement = lazy(() => import('../ReceiptManagement').then(m => ({ default: m.ReceiptManagement })));
const InvoiceManagement = lazy(() => import('../InvoiceManagement').then(m => ({ default: m.InvoiceManagement })));
const OrderActivityHistory = lazy(() => import('../OrderActivityHistory').then(m => ({ default: m.OrderActivityHistory })));
const DailyClosingSummaryView = lazy(() => import('../DailyClosingSummaryView').then(m => ({ default: m.DailyClosingSummaryView })));
const AnalyticsPanel = lazy(() => import('../AnalyticsPanel').then(m => ({ default: m.AnalyticsPanel })));
const ProfitAnalyticsPanel = lazy(() => import('../ProfitAnalyticsPanel').then(m => ({ default: m.ProfitAnalyticsPanel })));
const ItemisedConsumptionPanel = lazy(() => import('../itemised-consumption/ItemisedConsumptionPanel').then(m => ({ default: m.ItemisedConsumptionPanel })));
const StockItemManagement = lazy(() => import('../StockItemManagement').then(m => ({ default: m.StockItemManagement })));
const InventoryManagement = lazy(() => import('../InventoryManagement').then(m => ({ default: m.InventoryManagement })));
const CostManagementPanel = lazy(() => import('../CostManagementPanel'));
const InventoryCountPanel = lazy(() => import('../InventoryCountPanel'));
const VarianceReportPanel = lazy(() => import('../VarianceReportPanel'));
const InventoryAuditPanel = lazy(() => import('../InventoryAuditPanel').then(m => ({ default: m.InventoryAuditPanel })));
const ProductManagement = lazy(() => import('../ProductManagement').then(m => ({ default: m.ProductManagement })));
const CategoryManagement = lazy(() => import('../CategoryManagement').then(m => ({ default: m.CategoryManagement })));
const UserManagement = lazy(() => import('../UserManagement').then(m => ({ default: m.UserManagement })));
const CustomerManagement = lazy(() => import('../CustomerManagement').then(m => ({ default: m.CustomerManagement })));
const TillManagement = lazy(() => import('../TillManagement').then(m => ({ default: m.TillManagement })));
const TableManagement = lazy(() => import('../TableManagement').then(m => ({ default: m.TableManagement })));

interface AdminPanelProps {
  currentUser: User;
  onLogout: () => void;
  onDataUpdate: () => void;
  onAssignDevice: (tillId: number) => void;
  products: Product[];
  categories: Category[];
  users: User[];
  tills: Till[];
  settings: Settings;
  transactions: Transaction[];
  tabs: Tab[];
  stockItems: StockItem[];
  stockAdjustments: StockAdjustment[];
  orderActivityLogs: OrderActivityLog[];
  taxRates: TaxRate[];
  assignedTillId: number | null;
  onSwitchToPos: () => void;
}

// Unknown hash routes (e.g. a mistyped deep link): show an explicit not-found
// screen instead of silently redirecting to the dashboard, which hid bad links.
const NotFoundRoute: React.FC<{ onSwitchToPos: () => void }> = ({ onSwitchToPos }) => {
  const { t } = useTranslation();
  return (
    <EmptyState
      message={t('general.notFound', { ns: 'errors' })}
      action={
        <button
          onClick={onSwitchToPos}
          className="bg-sky-700 hover:bg-sky-600 font-bold py-2 px-4 min-h-11 rounded-md transition"
        >
          {t('header.switchToPos', { ns: 'admin' })}
        </button>
      }
    />
  );
};

// A feature the admin switched off (Settings → General → Features): its route
// is reachable by hash/link but must not render the live view.
const FeatureDisabledRoute: React.FC = () => {
  const { t } = useTranslation('admin');
  return (
    <div className="flex-grow flex flex-col">
      <EmptyState
        message={t('settings.features.disabledMessage')}
        action={
          <Link
            to="/settings/general"
            className="bg-sky-700 hover:bg-sky-600 font-bold py-2 px-4 min-h-11 rounded-md transition"
          >
            {t('settings.features.goToSettings')}
          </Link>
        }
      />
    </div>
  );
};

export const AdminPanel: React.FC<AdminPanelProps> = (props) => {
  const {
    currentUser, onLogout, onAssignDevice, assignedTillId, onSwitchToPos,
    onDataUpdate, products, categories, users, tills, settings,
    transactions, tabs, stockItems, orderActivityLogs, taxRates
  } = props;

  const { t } = useTranslation('admin');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // Bug 041: the nav scrolls (content overflows the viewport height on
  // tablets); a bottom fade hints at the hidden items until the nav is
  // scrolled to the bottom. Always rendered, class-toggled, so it is
  // testable in jsdom.
  const [navAtBottom, setNavAtBottom] = useState(false);
  const handleNavScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setNavAtBottom(el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
  };

  // Feature toggles gate the routes too, not just the sidebar: a disabled
  // feature's direct hash link must not render live data.
  const invoicesEnabled = settings.features?.invoices ?? true;
  const customersEnabled = settings.features?.customers ?? true;
  const inventoryEnabled = settings.features?.inventory ?? true;

  const handleSettingsUpdate = async (newSettings: Settings) => {
    await settingApi.saveSettings(newSettings);
    onDataUpdate();
  };
  const handleTaxUpdate = (tax: Settings['tax']) => handleSettingsUpdate({ ...settings, tax });
  const handleBusinessDayUpdate = (businessDay: Settings['businessDay']) => handleSettingsUpdate({ ...settings, businessDay });
  const handleEmailUpdate = (email: Settings['email']) => handleSettingsUpdate({ ...settings, email });
  const handleReceiptUpdate = (receipt: Settings['receiptFromPaymentModal']) => handleSettingsUpdate({ ...settings, receiptFromPaymentModal: receipt });
  const handleFeaturesUpdate = (features: Settings['features']) => handleSettingsUpdate({ ...settings, features });
  const handleLoginSettingsUpdate = (login: NonNullable<Settings['login']>) => handleSettingsUpdate({ ...settings, login });
  const handlePasswordPolicyUpdate = (passwordPolicy: NonNullable<Settings['passwordPolicy']>) => handleSettingsUpdate({ ...settings, passwordPolicy });
  const handleBusinessInfoUpdate = (business: Settings['business']) => handleSettingsUpdate({ ...settings, business });

  return (
    <HashRouter>
      <div className="w-screen h-screen bg-slate-800 text-white flex flex-col min-w-[320px]">
        <header className="flex-shrink-0 bg-slate-900 p-4 flex justify-between items-center border-b border-slate-700">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden min-h-11 min-w-11 p-2 rounded-md hover:bg-slate-700 transition flex items-center justify-center"
              aria-label={t('openMenu')}
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <div>
              <h1 className="text-2xl font-bold text-amber-400">{t('title')}</h1>
              <p className="text-sm text-slate-400">{t('header.loggedInAs', { name: currentUser.name })}</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <button onClick={onSwitchToPos} className="bg-sky-700 hover:bg-sky-600 font-bold py-2 px-4 min-h-11 rounded-md transition">
              {t('header.switchToPos')}
            </button>
            <button onClick={onLogout} className="bg-red-700 hover:bg-red-600 font-bold py-2 px-4 min-h-11 rounded-md transition">
              {t('header.logout')}
            </button>
          </div>
        </header>
        <div className="flex-grow flex overflow-hidden relative">
          {sidebarOpen && (
            <div
              className="fixed inset-0 bg-black bg-opacity-50 z-40 lg:hidden"
              onClick={() => setSidebarOpen(false)}
            />
          )}
          <nav
            className={`fixed lg:relative inset-y-0 left-0 z-50 bg-slate-900 flex-shrink-0 transform transition-transform duration-300 lg:transform-none ${
              sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
            } ${sidebarCollapsed ? 'lg:w-20' : 'lg:w-72'} w-64`}
          >
            {/* Scroll container (moved off the nav so the fade stays pinned
                to the visible bottom edge) */}
            <div
              className="h-full overflow-y-auto p-4 space-y-1"
              onScroll={handleNavScroll}
              data-testid="sidebar-nav-scroll"
            >
            <div className="flex justify-between items-center mb-4 lg:hidden">
              <h2 className="text-lg font-bold text-amber-400">{t('title')}</h2>
              <button
                onClick={() => setSidebarOpen(false)}
                className="min-h-11 min-w-11 p-2 rounded-md hover:bg-slate-700 transition flex items-center justify-center"
                aria-label={t('closeMenu')}
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="hidden lg:flex justify-end mb-2">
              <button
                onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
                className="min-h-11 min-w-11 p-2 rounded-md hover:bg-slate-700 transition flex items-center justify-center"
                aria-label={sidebarCollapsed ? t('expandSidebar') : t('collapseSidebar')}
              >
                <svg className={`w-5 h-5 transition-transform duration-300 ${sidebarCollapsed ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
                </svg>
              </button>
            </div>
            {NAV_SECTIONS
              .map((section) => ({
                ...section,
                // Feature toggles: hide entry points for disabled features.
                items: section.items.filter((item) => {
                  if (item.path === '/invoices') return invoicesEnabled;
                  if (item.path === '/customers') return customersEnabled;
                  if (item.path === '/inventory') return inventoryEnabled;
                  return true;
                }),
              }))
              .filter((section) => section.items.length > 0)
              .map((section) => (
              <div key={section.labelKey}>
                {!sidebarCollapsed && (
                  <p className="pt-4 pb-1 px-3 text-xs font-bold uppercase tracking-wider text-slate-400">
                    {t(section.labelKey)}
                  </p>
                )}
                {section.items.map((item) => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    end={item.path === '/'}
                    onClick={() => setSidebarOpen(false)}
                    title={t(item.labelKey)}
                    className={({ isActive }) =>
                      `w-full text-left p-3 rounded-md font-semibold transition flex items-center gap-3 mt-1 ${
                        isActive ? 'bg-amber-700 text-white' : 'hover:bg-slate-700'
                      }`
                    }
                  >
                    <span className="flex-shrink-0 relative">
                      <item.icon />
                      {sidebarCollapsed && item.badge && <item.badge collapsed />}
                    </span>
                    {!sidebarCollapsed && <span className="truncate flex-1">{t(item.labelKey)}</span>}
                    {!sidebarCollapsed && item.badge && <item.badge />}
                  </NavLink>
                ))}
              </div>
            ))}
            </div>
            {/* 'More below' affordance: fades the last items into the nav
                background until the nav is scrolled to the bottom */}
            <div
              aria-hidden="true"
              data-testid="sidebar-scroll-fade"
              className={`pointer-events-none absolute bottom-0 left-0 right-0 h-6 bg-gradient-to-t from-slate-900 to-transparent transition-opacity ${navAtBottom ? 'opacity-0' : 'opacity-100'}`}
            />
          </nav>
          {/* pb-24 keeps the last row clear of the fixed virtual-keyboard FAB (bottom-right). */}
          <main className="flex-grow p-4 md:p-6 pb-24 md:pb-24 bg-slate-900 flex flex-col overflow-y-auto">
            <Suspense fallback={<div className="flex items-center justify-center h-full text-slate-400">{t('buttons.loading', { ns: 'common' })}</div>}>
              <Routes>
                <Route path="/" element={
                  <DashboardView
                    transactions={transactions}
                    tabs={tabs}
                    users={users}
                    tills={tills}
                    settings={settings}
                    currentUser={currentUser}
                    stockItems={stockItems}
                  />
                } />
                <Route path="/transactions" element={
                  <TransactionHistory transactions={transactions} users={users} tills={tills} settings={settings} onDataUpdate={onDataUpdate} />
                } />
                <Route path="/receipts" element={<ReceiptManagement onDataUpdate={onDataUpdate} />} />
                <Route path="/invoices" element={invoicesEnabled ? <InvoiceManagement onDataUpdate={onDataUpdate} /> : <FeatureDisabledRoute />} />
                <Route path="/activity" element={<OrderActivityHistory logs={orderActivityLogs} />} />
                <Route path="/daily-closings" element={<DailyClosingSummaryView currentUserRole={currentUser.role} />} />
                <Route path="/analytics" element={<AnalyticsView />}>
                  <Route index element={
                    <AnalyticsPanel transactions={transactions} products={products} categories={categories} settings={settings} />
                  } />
                  <Route path="profit" element={<ProfitAnalyticsPanel />} />
                  <Route path="consumption" element={<ItemisedConsumptionPanel categories={categories} stockItems={stockItems} />} />
                </Route>
                <Route path="/inventory" element={inventoryEnabled ? <InventoryView /> : <FeatureDisabledRoute />}>
                  <Route index element={
                    <StockItemManagement stockItems={stockItems} products={products} onDataUpdate={onDataUpdate} />
                  } />
                  <Route path="adjustments" element={
                    <InventoryManagement stockItems={stockItems} stockAdjustments={props.stockAdjustments} currentUser={currentUser} products={products} categories={categories} onDataUpdate={onDataUpdate} />
                  } />
                  <Route path="costs" element={<CostManagementPanel stockItems={stockItems} />} />
                  <Route path="counts" element={<InventoryCountPanel />} />
                  <Route path="variance" element={<VarianceReportPanel />} />
                  <Route path="audit" element={<InventoryAuditPanel />} />
                </Route>
                <Route path="/products" element={
                  <ProductManagement products={products} categories={categories} stockItems={stockItems} taxRates={taxRates} onDataUpdate={onDataUpdate} />
                } />
                <Route path="/categories" element={
                  <CategoryManagement categories={categories} tills={tills} onDataUpdate={onDataUpdate} />
                } />
                <Route path="/users" element={
                  <UserManagement users={users} transactions={transactions} orderActivityLogs={orderActivityLogs} settings={settings} onDataUpdate={onDataUpdate} />
                } />
                <Route path="/customers" element={customersEnabled ? <CustomerManagement onDataUpdate={onDataUpdate} /> : <FeatureDisabledRoute />} />
                <Route path="/tills" element={
                  <TillManagement tills={tills} onDataUpdate={onDataUpdate} assignedTillId={assignedTillId} onAssignDevice={onAssignDevice} />
                } />
                <Route path="/tables" element={
                  <TableErrorBoundary>
                    <TableProvider>
                      <TableManagement />
                    </TableProvider>
                  </TableErrorBoundary>
                } />
                <Route path="/settings" element={<SettingsView />}>
                  <Route index element={<Navigate to="general" replace />} />
                  <Route path="general" element={
                    <GeneralSettingsView business={settings.business} onBusinessInfoUpdate={handleBusinessInfoUpdate} features={settings.features} onFeaturesUpdate={handleFeaturesUpdate} />
                  } />
                  <Route path="business-day" element={
                    <BusinessDaySettings settings={settings.businessDay} onUpdate={handleBusinessDayUpdate} />
                  } />
                  <Route path="tax" element={<TaxSettings settings={settings.tax} onUpdate={handleTaxUpdate} />} />
                  <Route path="receipt" element={
                    <ReceiptSettings settings={settings.receiptFromPaymentModal} onUpdate={handleReceiptUpdate} />
                  } />
                  <Route path="email" element={<EmailSettings settings={settings.email} onUpdate={handleEmailUpdate} />} />
                  <Route path="security" element={<SecuritySettingsView login={settings.login} onLoginUpdate={handleLoginSettingsUpdate} passwordPolicy={settings.passwordPolicy} onPasswordPolicyUpdate={handlePasswordPolicyUpdate} />} />
                  <Route path="backup" element={<BackupSettings />} />
                  <Route path="devices" element={<DevicesSettings currentUserRole={currentUser.role} />} />
                </Route>
                <Route path="*" element={<NotFoundRoute onSwitchToPos={onSwitchToPos} />} />
              </Routes>
            </Suspense>
          </main>
        </div>
      </div>
    </HashRouter>
  );
};
