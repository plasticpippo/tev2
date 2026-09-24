import React from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, User, Tab, TableCheck, TaxSettings } from '../../shared/types';
import { formatCurrency } from '../utils/formatting';
import { computeOrderTotals } from '../utils/orderTotals';
import { addMoney, multiplyMoney } from '../utils/money';
import { EditModeOverlay } from '../src/components/EditModeOverlay';
import { useLayout } from '../src/contexts/LayoutContext';

interface OrderPanelProps {
  orderItems: OrderItem[];
  user: User;
  taxSettings: TaxSettings;
  // Fix: Changed productId from number to orderItemId (string) to match the OrderItem type and the handler in App.tsx.
  onUpdateQuantity: (orderItemId: string, newQuantity: number) => void;
  onClearOrder: () => void;
  onPayment: () => void;
  // Opens the Tables & Tabs modal (the single table-service surface).
  onOpenTablesTabs?: () => void;
  onLogout: () => void;
  activeTab: Tab | null;
  onSaveTab: () => void;
  // Voids the active tab (confirm handled inside OrderPanel); context toasts errors.
  onVoidTab: (tabId: number) => void;
  activeTableCheck: TableCheck | null;
  onSaveCheck: () => void;
}

export const OrderPanel: React.FC<OrderPanelProps> = ({ orderItems, user, taxSettings, onUpdateQuantity, onClearOrder, onPayment, onOpenTablesTabs, onLogout, activeTab, onSaveTab, onVoidTab, activeTableCheck, onSaveCheck }) => {
  const { t } = useTranslation(['pos', 'common']);
  
  // Try to get layout context (will be undefined if not within LayoutProvider)
  let layoutContext;
  try {
    layoutContext = useLayout();
  } catch {
    // Not within LayoutProvider, that's okay
    layoutContext = null;
  }

  const { subtotal } = computeOrderTotals(orderItems, taxSettings);

  /**
   * Renders individual order items with quantity controls
   */
  const renderOrderItems = () => {
    if (orderItems.length === 0) {
      return <p className="text-slate-500 text-center mt-10">{t('pos:cart.empty')}</p>;
    }

    return (
      <div className="space-y-3">
        {orderItems.map(item => (
          <div key={item.id} className="bg-slate-800 p-3 rounded-md flex justify-between items-center">
            <div>
              <p className="font-semibold">{item.name || t('pos:cart.itemVariant', { variantId: item.variantId })}</p>
              <p className="text-slate-400 text-sm">{formatCurrency(item.price)}</p>
            </div>
            <div className="flex items-center gap-2 md:gap-3">
              {/* Fix: item.id is a string, and onUpdateQuantity now correctly accepts it. */}
<button onClick={() => onUpdateQuantity(item.id, item.quantity - 1)} className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex-shrink-0 flex items-center justify-center active:bg-slate-600 transition">-</button>
<span className="w-8 text-center font-bold text-lg">{item.quantity}</span>
<button onClick={() => onUpdateQuantity(item.id, item.quantity + 1)} className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex-shrink-0 flex items-center justify-center active:bg-slate-600 transition">+</button>
            </div>
          </div>
        ))}
      </div>
    );
  };

  /**
   * Bottom action rows shared by all three states (C3): two big squares
   * (Tables & Tabs / Payment) plus a slim red Clear bar when there are items.
   */
  const renderBottomSquares = () => (
    <>
      <div className="flex gap-2">
        {onOpenTablesTabs && (
          <button
            onClick={onOpenTablesTabs}
            className="btn btn-info flex-1 min-h-11 h-24 max-h-28 flex flex-col items-center justify-center gap-1 text-sm"
          >
            <span className="text-2xl leading-none">🪑</span>
            <span>{t('pos:tablesTabs.button')}</span>
          </button>
        )}
        <button
          onClick={onPayment}
          disabled={orderItems.length === 0}
          className="btn btn-success flex-1 min-h-11 h-24 max-h-28 flex flex-col items-center justify-center gap-1 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span className="text-2xl leading-none">€</span>
          <span>{t('pos:cart.payment')}</span>
        </button>
      </div>
      {orderItems.length > 0 && (
        <button
          onClick={() => { if (window.confirm(t('pos:cart.clearOrderConfirm'))) onClearOrder(); }}
          className="btn btn-danger w-full min-h-11 py-1 text-sm"
        >
          {t('pos:cart.clearOrder')}
        </button>
      )}
    </>
  );

  /**
   * Renders the action buttons when a tab is active
   */
  const renderActiveTabButtons = () => (
    <>
      <button	onClick={onSaveTab}	className="btn btn-primary w-full min-h-11">
        {t('pos:cart.saveTabStartNew')}
      </button>
      <button
        onClick={() => {
          if (!activeTab) return;
          const total = orderItems.reduce((sum, i) => addMoney(sum, multiplyMoney(i.price, i.quantity)), 0);
          const message = orderItems.length > 0
            ? t('pos:floorPlan.voidConfirmItems', { name: activeTab.name, count: orderItems.length, total: total.toFixed(2) })
            : t('pos:floorPlan.voidConfirm', { name: activeTab.name });
          if (window.confirm(message)) onVoidTab(activeTab.id);
        }}
        className="btn btn-danger w-full min-h-11"
      >
        {t('pos:cart.voidTab')}
      </button>
      {renderBottomSquares()}
    </>
  );

  /**
   * Renders the action buttons when a table check is active.
   * Mirrors renderActiveTabButtons: save the cart back to the check, or pay it.
   */
  const renderActiveCheckButtons = () => (
    <>
      <button
	onClick={onSaveCheck}
	className="btn btn-primary w-full min-h-11"
>
        {t('pos:cart.saveCheckStartNew')}
      </button>
      {renderBottomSquares()}
    </>
  );

  /**
   * Renders the action buttons when no tab is active
   */
  const renderNoTabButtons = () => (
    <>
      {renderBottomSquares()}
    </>
  );

  return (
    <div className="w-full md:w-80 lg:w-96 bg-slate-800 border-l border-slate-700 relative flex flex-col h-full min-w-0 overflow-hidden">
      {/* Header section - stays at top */}
      <div className="p-4 border-b border-slate-700 flex-shrink-0 flex justify-between items-start">
        <div>
          <p className="text-gray-400 text-sm">{t('pos:order.loggedInAs')}</p>
          <p className="text-white font-semibold">
            {user?.name}
            <span className="text-purple-400 text-xs ml-2">
              ({user?.role})
            </span>
          </p>
        </div>
        <button onClick={onLogout} className="btn btn-danger btn-sm min-h-11 min-w-11">
          {t('common:buttons.logout')}
        </button>
      </div>

      {/* Active Tab indicator */}
      {activeTab && (
        <div className="bg-sky-800 p-2 rounded-md my-2 mx-4 text-center border border-sky-600">
          <p className="font-bold text-sky-200">{t('pos:order.editingTab', { name: activeTab.name })}</p>
        </div>
      )}

      {/* Active Table Check indicator (mutually exclusive with activeTab) */}
      {activeTableCheck && (
        <div className="bg-emerald-800 p-2 rounded-md my-2 mx-4 text-center border border-emerald-600">
          <p className="font-bold text-emerald-200">{t('pos:order.editingCheck', { name: activeTableCheck.name })}</p>
        </div>
      )}

      {/* Scrollable order items section - constrained height */}
      <div className="flex-1 p-4 overflow-y-auto flex flex-col">
        <h2 className="text-2xl font-bold text-yellow-500 mb-4 flex-shrink-0">{t('pos:cart.title')}</h2>
        
        {/* Scrollable order items container */}
        <div className="overflow-y-auto flex-grow">
          {orderItems.length === 0 ? (
            <div className="text-center text-gray-500 mt-20">
              {t('pos:cart.empty')}
            </div>
          ) : (
            <div>
              {renderOrderItems()}
            </div>
          )}
        </div>

        {/* Edit Mode Overlay - covers this section when in edit mode */}
        {layoutContext && <EditModeOverlay />}
      </div>

      {/* Fixed bottom section with payment controls */}
      <div className="p-4 border-t border-slate-700 flex-shrink-0 bg-slate-800">
        {orderItems.length > 0 && (
          <div className="flex justify-between text-xl mb-4">
            <span>{t('pos:cart.subtotal')}</span>
            <span className="font-bold">{formatCurrency(subtotal)}</span>
          </div>
        )}

        {activeTab
          ? renderActiveTabButtons()
          : activeTableCheck
            ? renderActiveCheckButtons()
            : renderNoTabButtons()
        }
      </div>
    </div>
  );
};
