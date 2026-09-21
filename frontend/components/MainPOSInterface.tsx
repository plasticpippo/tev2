import React, { useState } from 'react';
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
import { FloorPlanView } from './floorplan/FloorPlanView';
import { SendToTableModal } from './SendToTableModal';
import FullscreenToggle from './FullscreenToggle';

export const MainPOSInterface: React.FC = () => {
  const { t } = useTranslation(['pos', 'common']);
  // Mobile tab state for phone/tablet view (< 768px - md breakpoint). In the
  // grid view the first tab is the product grid; in the tables view it is the
  // floor plan (labelled by posView).
  const [activeMobileTab, setActiveMobileTab] = useState<'grid' | 'cart'>('grid');
  const [isSendToTableModalOpen, setIsSendToTableModalOpen] = useState(false);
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
    posView,
    setPosView,
    setFloorPlanSection,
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

  // The cart's "Tabs" button jumps to the floor plan's Bar section — tabs and
  // table checks are presented as one surface there.
  const openBarSection = () => {
    setPosView('tables');
    setFloorPlanSection({ kind: 'bar' });
    setActiveMobileTab('grid');
  };

  const switchPosView = (view: 'grid' | 'tables') => {
    setPosView(view);
    setActiveMobileTab('grid');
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
      onSendToTable={tablesEnabled ? () => setIsSendToTableModalOpen(true) : undefined}
      onOpenTabs={tabsEnabled ? openBarSection : undefined}
      onLogout={handleLogout}
      activeTab={activeTab}
      onSaveTab={handleSaveTab}
      activeTableCheck={activeTableCheck}
      onSaveCheck={handleSaveCheck}
    />
  );

  const renderFloorPlan = () => (
    <FloorPlanView
      tables={appData.tables}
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
      onCreateTab={() => handleCreateTab()}
      onPayTab={handlePayTab}
      onAddToTab={handleAddToTab}
      onCloseTab={handleCloseTab}
      onUpdateTab={handleUpdateTab}
      tabsEnabled={tabsEnabled}
    />
  );

return (
  <>
   <div className="w-screen h-dvh bg-slate-800 text-white flex flex-col p-4 gap-4 min-w-[320px]">
 <div className="absolute top-2 right-2 flex items-center gap-2 z-30">
 {companyName && (
 <span
 className="bg-slate-900/80 border border-sky-500/30 text-sky-300 text-sm font-semibold py-2 px-4 min-h-11 flex items-center rounded-md"
 title={companyName}
 >
 {companyName}
 </span>
 )}
 <FullscreenToggle />
 {/* POS surface toggle: product grid <-> table floor plan */}
 {tablesEnabled && (
 <div className="flex bg-slate-700 rounded-md overflow-hidden">
 <button
 onClick={() => switchPosView('grid')}
 aria-pressed={posView === 'grid'}
 className={`font-bold py-2 px-4 min-h-11 text-sm transition ${
 posView === 'grid' ? 'bg-amber-600 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
 }`}
 >
 {t('pos:productGrid.title')}
 </button>
 <button
 onClick={() => switchPosView('tables')}
 aria-pressed={posView === 'tables'}
 className={`font-bold py-2 px-4 min-h-11 text-sm transition ${
 posView === 'tables' ? 'bg-amber-600 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
 }`}
 >
 {t('pos:floorPlan.title')}
 </button>
 </div>
 )}
 {currentUser.role === 'Admin' && (
 <button
 onClick={() => setIsAdminPanelOpen(true)}
 className="bg-purple-700 hover:bg-purple-600 text-white font-bold py-2 px-4 min-h-11 rounded-md"
 >
 {t('pos:admin.panel')}
 </button>
 )}
 </div>

        <main className="flex-grow flex flex-col lg:flex-row gap-4 overflow-hidden min-h-0">
          {assignedTillId ? (
            (tablesEnabled && posView === 'tables') ? (
              <>
                {/* Desktop/Tablet: floor plan with the cart always visible beside it */}
                <div className="hidden md:flex flex-row h-full w-full gap-4 min-h-0">
                  <div className="flex-1 min-w-0 h-full overflow-hidden">
                    {renderFloorPlan()}
                  </div>
                  <div className="w-80 lg:w-96 h-full flex-shrink-0">
                    {renderOrderPanel()}
                  </div>
                </div>

                {/* Mobile: bottom tabs switch between floor plan and cart */}
                <div className="flex md:hidden flex-col h-full min-h-0">
                  <div className="flex-1 min-h-0 overflow-hidden">
                    {activeMobileTab === 'cart' ? (
                      renderOrderPanel()
                    ) : (
                      renderFloorPlan()
                    )}
                  </div>
                  <MobilePosTabBar
                    activeTab={activeMobileTab}
                    onTabChange={setActiveMobileTab}
                    firstTabLabel={t('pos:floorPlan.title')}
                    orderItemsCount={orderItems.length}
                  />
                </div>
              </>
            ) : (
            <LayoutProvider tillId={assignedTillId} initialCategoryId={'favourites'}>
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
            </LayoutProvider>
            )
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

      <SendToTableModal
        isOpen={isSendToTableModalOpen}
        onClose={() => setIsSendToTableModalOpen(false)}
        tables={tablesEnabled ? appData.tables : []}
        tableChecks={appData.tableChecks}
        orderItems={orderItems}
      />

      <VirtualKeyboard />
    </>
  );
};

// Component to show loading states for layout operations
const LayoutLoadingOverlay: React.FC = () => {
  const { t } = useTranslation('pos');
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
