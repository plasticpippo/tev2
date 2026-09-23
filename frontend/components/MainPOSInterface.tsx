import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppContext } from '../contexts/AppContext';
import { loadPersistedState } from '../utils/persistState';
import { LayoutProvider, useLayout } from '../src/contexts/LayoutContext';
import { ProductGridLayout } from '../src/components/layout/ProductGridLayout';

import { LoginScreen } from './LoginScreen';
import { OrderPanel } from './OrderPanel';
import { AdminPanel } from './admin/AdminPanel';
import { EditLayoutButton } from '../src/components/EditLayoutButton';
import { PaymentModal } from './PaymentModal';
import { MobilePosTabBar } from './MobilePosTabBar';
import { TillSetupScreen } from './TillSetupScreen';
import { VirtualKeyboard } from './VirtualKeyboard';
import { TablesTabsModal } from './TablesTabsModal';
import FullscreenToggle from './FullscreenToggle';

export const MainPOSInterface: React.FC = () => {
  const { t } = useTranslation(['pos', 'common']);
  // Mobile tab state for phone/tablet view (< 768px - md breakpoint): the
  // product grid vs the cart. The floor plan is no longer a POS surface —
  // it lives inside the Tables & Tabs modal.
  const [activeMobileTab, setActiveMobileTab] = useState<'grid' | 'cart'>('grid');
  const [isTablesTabsOpen, setIsTablesTabsOpen] = useState(false);
  const {
    isLoading,
    currentUser,
    assignedTillId,
    isAdminPanelOpen,
    setIsAdminPanelOpen,
    orderItems,
    activeTab,
    isPaymentModalOpen,
    setIsPaymentModalOpen,
    appData,
    currentTillName,
    handleLogout,
    handleAddToCart,
    handleUpdateQuantity,
    clearOrder,
    handleConfirmPayment,
    handleCreateTab,
    handleAddToTab,
    handleLoadTab,
    handleCloseTab,
    handleSaveTab,
    handleUpdateTab,
    handleCreateCheck,
    handleLoadCheck,
    handleSaveCheck,
    handleCloseCheck,
    handleRequestBill,
    handleUpdateCheck,
    handleTransfer,
    handlePayOrderItems,
    activeTableCheck,
    handleTillSelect,
    handleLogin,
    fetchData,
    debouncedFetchData,
    handleAssignDevice,
    makableVariantIds
  } = useAppContext();

  // Feature toggles (admin Settings → General, UI-gating only). Defaults ON
  // so an older backend without the fields changes nothing.
  const features = appData.settings?.features;
  const tabsEnabled = features?.tabs ?? true;
  const tablesEnabled = features?.tables ?? true;
  // The modal is the only tables/tabs surface; hidden entirely when both
  // features are off.
  const tablesTabsEnabled = tabsEnabled || tablesEnabled;

  // Paying a check/tab = load it into the cart (which the payment engine
  // already knows how to settle atomically via activeTableCheckId/activeTabId)
  // and open the payment modal. Everything needed is already in AppContext.
  // The loaders toast on failure (missing/empty check or tab, session save
  // error) — opening a €0.00 modal over the wrong cart is the bug this guards.
  const handlePayCheck = async (checkId: string) => {
    if (!(await handleLoadCheck(checkId))) return;
    setIsPaymentModalOpen(true);
  };

  const handlePayTab = async (tabId: number) => {
    if (!(await handleLoadTab(tabId))) return;
    setIsPaymentModalOpen(true);
  };

  // --- RENDER LOGIC ---
  // Company this machine is bound to (owner login sets it; null self-hosted).
  const companyName = loadPersistedState().tenantName;
  if (isLoading) {
    return <div className="bg-slate-900 text-white w-screen h-dvh flex items-center justify-center">{t('common:app.loading')}</div>;
  }

  // Settings failed to load: without them the POS cannot charge correctly, and
  // this screen would sit on "Loading POS…" forever. Offer recovery instead.
  if (!appData.settings) {
    return (
      <div className="bg-slate-900 text-white w-screen h-dvh flex flex-col items-center justify-center gap-4 p-4 text-center">
        <p className="text-red-400 text-lg font-semibold" role="alert">{t('common:app.settingsLoadFailed')}</p>
        <div className="flex gap-3">
          <button
            onClick={() => fetchData()}
            className="bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 px-6 rounded-md transition"
          >
            {t('common:buttons.retry')}
          </button>
          <button
            onClick={handleLogout}
            className="bg-slate-700 hover:bg-slate-600 text-white font-bold py-3 px-6 rounded-md transition"
          >
            {t('common:buttons.logout')}
          </button>
        </div>
      </div>
    );
  }

  if (!assignedTillId && currentUser?.role === 'Admin') {
    return <TillSetupScreen tills={appData.tills} onTillSelect={handleTillSelect} />;
  }

  if (!currentUser) {
    return (
      <>
        <LoginScreen onLogin={handleLogin} assignedTillId={assignedTillId} currentTillName={currentTillName} />
        <VirtualKeyboard />
      </>
    );
  }

  if (isAdminPanelOpen && currentUser.role === 'Admin') {
    return (
      <>
        <AdminPanel
          currentUser={currentUser}
          onLogout={handleLogout}
          products={appData.products}
          categories={appData.categories}
          users={appData.users}
          tills={appData.tills}
          settings={appData.settings!}
          transactions={appData.transactions}
          tabs={appData.tabs}
          stockItems={appData.stockItems}
          stockAdjustments={appData.stockAdjustments}
          orderActivityLogs={appData.orderActivityLogs}
          taxRates={appData.taxRates}
          onDataUpdate={debouncedFetchData}
          assignedTillId={assignedTillId}
          onAssignDevice={handleAssignDevice}
          onSwitchToPos={() => {
            // Drop the admin-route hash so reloading stays in the POS.
            if (window.location.hash.startsWith('#/')) {
              window.history.replaceState(null, '', window.location.pathname + window.location.search);
            }
            setIsAdminPanelOpen(false);
          }}
        />
        <VirtualKeyboard />
      </>
    );
  }

  const renderOrderPanel = () => (
    <OrderPanel
      orderItems={orderItems}
      user={currentUser}
      taxSettings={appData.settings!.tax}
      onUpdateQuantity={handleUpdateQuantity}
      onClearOrder={() => clearOrder(true)}
      onPayment={() => setIsPaymentModalOpen(true)}
      onOpenTablesTabs={tablesTabsEnabled ? () => setIsTablesTabsOpen(true) : undefined}
      onLogout={handleLogout}
      activeTab={activeTab}
      onSaveTab={handleSaveTab}
      activeTableCheck={activeTableCheck}
      onSaveCheck={handleSaveCheck}
    />
  );

  return (
    <PosShellWithLayout assignedTillId={assignedTillId ?? null}>
      <div className="w-screen h-dvh bg-slate-800 text-white flex flex-col p-4 gap-4 min-w-[320px]">
 <PosTopBar
   companyName={companyName}
   isAdmin={currentUser.role === 'Admin'}
   onOpenAdmin={() => setIsAdminPanelOpen(true)}
 />

        <main className="flex-grow flex flex-col lg:flex-row gap-4 overflow-hidden min-h-0">
          {assignedTillId ? (
            <>
              {/* Desktop/Tablet: Show both panels side by side */}
              <div className="hidden md:flex flex-row h-full w-full">
                <div className="flex-1 min-w-0 h-full flex flex-col relative z-20">
                  {/* Product Grid with Layout System */}
                  <div className="flex-1 overflow-y-auto overflow-x-hidden bg-slate-900">
                    <ProductGridLayout
                      products={appData.products}
                      categories={appData.categories}
                      onAddToCart={handleAddToCart}
                      makableVariantIds={makableVariantIds}
                      assignedTillId={assignedTillId}
                    />
                  </div>
                </div>

                <div className="w-full md:w-80 lg:w-96 h-full flex-shrink-0">
                  {renderOrderPanel()}
                </div>
              </div>

              {/* Mobile: Tab-based view with bottom tabs (< 768px) */}
              <div className="flex md:hidden flex-col h-full">
                {/* Content area - shows either grid or cart based on active tab */}
                <div className="flex-1 overflow-hidden">
                  {activeMobileTab === 'grid' ? (
                    <div className="h-full flex flex-col">
                      <div className="flex-1 overflow-y-auto bg-slate-900">
                        <ProductGridLayout
                          products={appData.products}
                          categories={appData.categories}
                          onAddToCart={handleAddToCart}
                          makableVariantIds={makableVariantIds}
                          assignedTillId={assignedTillId}
                        />
                      </div>
                      {currentUser.role === 'Admin' && (
                        <div className="p-4 border-t border-slate-700 flex-shrink-0 bg-slate-900">
                          <EditLayoutButton userRole="admin" />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="h-full">
                      {renderOrderPanel()}
                    </div>
                  )}
                </div>

                <MobilePosTabBar
                  activeTab={activeMobileTab}
                  onTabChange={setActiveMobileTab}
                  firstTabLabel={t('pos:productGrid.title')}
                  orderItemsCount={orderItems.length}
                />
              </div>
              <LayoutLoadingOverlay />
            </>
          ) : (
            <div className="flex items-center justify-center h-full text-gray-500 w-full">
              {t('pos:till.pleaseAssignTill')}
            </div>
          )}
        </main>
      </div>

      <PaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => setIsPaymentModalOpen(false)}
        orderItems={orderItems}
        taxSettings={appData.settings!.tax}
        settings={appData.settings}
        onConfirmPayment={handleConfirmPayment}
        tableOrder={activeTableCheck ? { checkId: activeTableCheck.id, items: activeTableCheck.items } : null}
        onPayOrderItems={handlePayOrderItems}
      />

      <TablesTabsModal
        isOpen={isTablesTabsOpen}
        onClose={() => setIsTablesTabsOpen(false)}
        showTables={tablesEnabled}
        showTabs={tabsEnabled}
        tables={tablesEnabled ? appData.tables : []}
        rooms={appData.rooms}
        tableChecks={appData.tableChecks}
        tabs={appData.tabs}
        activeTableCheck={activeTableCheck}
        currentUserRole={currentUser.role}
        onCreateCheck={handleCreateCheck}
        onUpdateCheck={handleUpdateCheck}
        onSaveCheck={handleSaveCheck}
        onCloseCheck={handleCloseCheck}
        onRequestBill={handleRequestBill}
        onPayCheck={handlePayCheck}
        onTransfer={handleTransfer}
        onPayTab={handlePayTab}
        onAddToTab={handleAddToTab}
        onCloseTab={handleCloseTab}
        onUpdateTab={handleUpdateTab}
        cartItems={orderItems}
        onCartSent={() => clearOrder(false)}
        onCreateTab={handleCreateTab}
        onLoadCheck={handleLoadCheck}
        onLoadTab={handleLoadTab}
      />

      <VirtualKeyboard />
    </PosShellWithLayout>
  );
};

// Wraps the whole POS screen (top bar included) in the LayoutProvider so
// EditLayoutButton's useLayout() works from the gear menu. The provider is
// safe with a null till: all fetches/effects guard on !tillId and stay idle.
const PosShellWithLayout: React.FC<{ assignedTillId: number | null; children: React.ReactNode }> = ({ assignedTillId, children }) => (
  <LayoutProvider tillId={assignedTillId} initialCategoryId={'favourites'}>
    {children}
  </LayoutProvider>
);

// Top-right chrome: fullscreen, then (for admins, or when a company badge
// exists) a gear button opening a dropdown with the company name, Edit Layout
// (admin + layout system available) and Admin Panel.
const PosTopBar: React.FC<{
  companyName: string | null;
  isAdmin: boolean;
  onOpenAdmin: () => void;
}> = ({ companyName, isAdmin, onOpenAdmin }) => {
  const { t } = useTranslation(['pos', 'common']);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Click-outside (and Escape) closes the dropdown.
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof MouseEvent && menuRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menuOpen]);

  // Layout context is available everywhere in the POS shell now (the provider
  // wraps the whole screen), so Edit Layout can live in this menu.
  let layoutAvailable = false;
  try {
    useLayout();
    layoutAvailable = true;
  } catch {
    layoutAvailable = false;
  }

  const showGear = isAdmin || !!companyName;
  if (!showGear) return <div className="absolute top-2 right-2 z-30"><FullscreenToggle /></div>;

  return (
    <div className="absolute top-2 right-2 flex items-center gap-2 z-30">
      <FullscreenToggle />
      <div className="relative" ref={menuRef}>
        <button
          onClick={() => setMenuOpen(o => !o)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={t('pos:gear.menu')}
          className="w-11 h-11 min-h-11 min-w-11 bg-slate-900/80 border border-slate-600 hover:bg-slate-700 rounded-md text-xl flex items-center justify-center transition"
        >
          ⚙
        </button>
        {menuOpen && (
          <div role="menu" className="absolute right-0 mt-2 w-56 bg-slate-900 border border-slate-600 rounded-md shadow-lg py-1 z-40">
            {companyName && (
              <div className="px-4 py-2 text-sky-300 text-sm font-semibold truncate border-b border-slate-700" title={companyName}>
                {companyName}
              </div>
            )}
            {isAdmin && layoutAvailable && (
              <div className="px-2 py-1">
                <EditLayoutButton userRole="admin" />
              </div>
            )}
            {isAdmin && (
              <button
                role="menuitem"
                onClick={() => { setMenuOpen(false); onOpenAdmin(); }}
                className="w-full text-left px-4 py-2 min-h-11 text-sm text-white hover:bg-slate-700 transition"
              >
                {t('pos:admin.panel')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

// Component to show loading states for layout operations
const LayoutLoadingOverlay: React.FC = () => {  const { t } = useTranslation('pos');
  const { isLoading, isSaving } = useLayout();

  if (isLoading || isSaving) {
    return (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
        <div className="bg-slate-800 p-6 rounded-lg">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-500 mx-auto"></div>
          <p className="text-white mt-4">
            {isSaving ? t('layout.saving') : t('layout.loading')}
          </p>
        </div>
      </div>
    );
  }

  return null;
};
