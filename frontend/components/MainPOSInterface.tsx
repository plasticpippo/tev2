import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppContext } from '../contexts/AppContext';
import { LayoutProvider, useLayout } from '../src/contexts/LayoutContext';
import { ProductGridLayout } from '../src/components/layout/ProductGridLayout';
import * as api from '../services/apiService';

import { LoginScreen } from './LoginScreen';
import { OrderPanel } from './OrderPanel';
import { AdminPanel } from './admin/AdminPanel';
import { EditLayoutButton } from '../src/components/EditLayoutButton';
import { PaymentModal } from './PaymentModal';
import { MobilePosTabBar } from './MobilePosTabBar';
import { TillSetupScreen } from './TillSetupScreen';
import { VirtualKeyboard } from './VirtualKeyboard';
import { TablesTabsModal } from './TablesTabsModal';
import { loadPersistedState } from '../utils/persistState';
import { ExpiryBanner } from './ExpiryBanner';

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
    handleConfirmPartialPayment,
    handleCreateTab,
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

  // Company this machine is bound to (owner login sets it; null self-hosted).
  const companyName = loadPersistedState().tenantName;

  // Paying a check = load it into the cart (which the payment engine already
  // knows how to settle atomically via activeTableCheckId) and open the
  // payment modal. Everything needed is already in AppContext. The loader
  // toasts on failure (missing/empty check, session save error) — opening a
  // €0.00 modal over the wrong cart is the bug this guards.
  const handlePayCheck = async (checkId: string) => {
    if (!(await handleLoadCheck(checkId))) return;
    setIsPaymentModalOpen(true);
  };

  // Paying a loaded table check goes through the table-pay endpoint, which
  // never touches the editing cart or its order-session — after a full
  // payout the check's lines kept sitting in both, and leaked into whatever
  // consumed the cart next (a newly created tab seeded with the cart, an
  // auto-send, or a boot restore). Track full settlement here: clear the
  // session the moment the check settles (a reload before the modal closes
  // must not resurrect paid items) and the cart when the modal closes (the
  // fully-paid view still reads it).
  const settledCheckIdRef = useRef<string | null>(null);
  const handlePayOrderItemsSyncCart = async (checkId: string, payload: Parameters<typeof handlePayOrderItems>[1]) => {
    const saved = await handlePayOrderItems(checkId, payload);
    if (saved && (saved.status === 'paid' || saved.items.length === 0)) {
      settledCheckIdRef.current = checkId;
      api.saveOrderSession([]).catch((error) => {
        console.error('Failed to clear order session after check payout:', error);
      });
    }
    return saved;
  };

  // --- RENDER LOGIC ---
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

  // Any logged-in user without a till gets the picker (GET /api/tills is
  // role-open); Admin-only gating used to park cashiers on a bare-text
  // screen with no logout.
  if (!assignedTillId && currentUser) {
    return <TillSetupScreen tills={appData.tills} onTillSelect={handleTillSelect} onLogout={handleLogout} />;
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
      onOpenAdmin={() => setIsAdminPanelOpen(true)}
      companyName={companyName}
      activeTab={activeTab}
      onSaveTab={handleSaveTab}
      onVoidTab={handleCloseTab}
      activeTableCheck={activeTableCheck}
      onSaveCheck={handleSaveCheck}
    />
  );

  return (
    <PosShellWithLayout assignedTillId={assignedTillId ?? null}>
      <div className="w-screen h-dvh bg-slate-800 text-white flex flex-col p-4 gap-4 min-w-[320px]">
        {/* Access-window warning: admin/owner only, header area near the tenant badge. */}
        <ExpiryBanner role={currentUser?.role} />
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
        onClose={() => {
          setIsPaymentModalOpen(false);
          // A fully-settled check's lines are still in the editing cart (the
          // table-pay endpoint never cleared it); drop them and their
          // session residue now that the fully-paid view is gone.
          if (settledCheckIdRef.current) {
            settledCheckIdRef.current = null;
            clearOrder(false);
          }
        }}
        orderItems={orderItems}
        taxSettings={appData.settings!.tax}
        settings={appData.settings}
        onConfirmPayment={handleConfirmPayment}
        onConfirmPartialPayment={handleConfirmPartialPayment}
        tableOrder={activeTableCheck ? { checkId: activeTableCheck.id, items: activeTableCheck.items } : null}
        onPayOrderItems={handlePayOrderItemsSyncCart}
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
