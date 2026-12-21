import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, User, Tab, TableCheck, TaxSettings } from '../../shared/types';
import { formatCurrency } from '../utils/formatting';
import { computeOrderTotals } from '../utils/orderTotals';
import { addMoney, multiplyMoney } from '../utils/money';
import { EditModeOverlay } from '../src/components/EditModeOverlay';
import { useLayout } from '../src/contexts/LayoutContext';
import { EditLayoutButton } from '../src/components/EditLayoutButton';
import FullscreenToggle from './FullscreenToggle';
// Gear-menu language toggle: instance import only (src/i18n is owned by another lane).
import i18n from '../src/i18n';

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
  // Opens the admin panel from the header gear menu.
  onOpenAdmin: () => void;
  // Bound company name (cloud): shown as a slim badge in the header.
  companyName?: string | null;
  activeTab: Tab | null;
  onSaveTab: () => void;
  // Voids the active tab (confirm handled inside OrderPanel); context toasts errors.
  onVoidTab: (tabId: number) => void;
  activeTableCheck: TableCheck | null;
  onSaveCheck: () => void;
}

export const OrderPanel: React.FC<OrderPanelProps> = ({ orderItems, user, taxSettings, onUpdateQuantity, onClearOrder, onPayment, onOpenTablesTabs, onLogout, onOpenAdmin, companyName, activeTab, onSaveTab, onVoidTab, activeTableCheck, onSaveCheck }) => {
  const { t } = useTranslation(['pos', 'common']);

  // Try to get layout context (will be undefined if not within LayoutProvider)
  let layoutContext;
  try {
    layoutContext = useLayout();
  } catch {
    // Not within LayoutProvider, that's okay
    layoutContext = null;
  }

  // Header gear menu (moved from the old PosTopBar): fullscreen toggle, then
  // (for admins) a gear opening a dropdown with Edit Layout (admin + layout
  // available) and Admin Panel. Click-outside and Escape close it.
  const isAdmin = /^admin$/i.test(user?.role ?? '');
  const showGear = isAdmin || !!companyName;
  // Language toggle: the menu item shows the language it would switch TO.
  const nextLang = /^it/i.test(i18n.language ?? '') ? 'en' : 'it';
  const [menuOpen, setMenuOpen] = useState(false);
  // Two-tap Clear guard: first tap arms the confirm row, second tap clears.
  const [confirmingClear, setConfirmingClear] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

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
            <svg className="w-7 h-7" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true">
              {/* Chair (was an emoji) */}
              <path strokeLinecap="round" strokeLinejoin="round" d="M7 3.75h10a1 1 0 0 1 1 1V12H6V4.75a1 1 0 0 1 1-1ZM6 12l-1.5 7.5M18 12l1.5 7.5M4.5 12h15M15 16.5H9" />
            </svg>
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
        // Inline two-tap confirm instead of window.confirm: dialog suppression
        // (kiosk WebViews, CDP automation, some tablets) silently returns false
        // and the button looks dead. Two-tap is un-suppressible.
        <div className="flex flex-col gap-2 w-full">
          {confirmingClear ? (
            <>
              {/* Question is plain text; the destructive action fires only from the Yes button. */}
              <p className="text-sm font-semibold text-red-300 text-center">
                {t('pos:cart.clearOrderConfirm')}
              </p>
              <div className="flex gap-2 w-full">
                <button
                  onClick={() => setConfirmingClear(false)}
                  className="btn btn-secondary flex-1 min-h-11 py-1 text-sm"
                >
                  {t('common:confirmation.cancel')}
                </button>
                <button
                  onClick={onClearOrder}
                  className="btn btn-danger flex-1 min-h-11 py-1 text-sm"
                >
                  {t('common:confirmation.yes')}
                </button>
              </div>
            </>
          ) : (
            <button
              onClick={() => setConfirmingClear(true)}
              className="btn btn-danger w-full min-h-11 py-1 text-sm"
            >
              {t('pos:cart.clearOrder')}
            </button>
          )}
        </div>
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
            ? t('pos:floorPlan.voidConfirmItems', { name: activeTab.name, count: orderItems.length, total: formatCurrency(total) })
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
        <div className="flex items-center gap-2">
          <FullscreenToggle />
          {showGear && (
            <div className="relative" ref={menuRef}>
                <button
                  onClick={() => setMenuOpen(o => !o)}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-label={t('pos:gear.menu')}
                  className="w-11 h-11 min-h-11 min-w-11 bg-slate-900/80 border border-slate-600 hover:bg-slate-700 rounded-md flex items-center justify-center transition"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true">
                    {/* Heroicons outline "cog-6-tooth" */}
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
                  </svg>
                </button>
                {menuOpen && (
                  <div role="menu" className="absolute right-0 mt-2 w-56 bg-slate-900 border border-slate-600 rounded-md shadow-lg py-1 z-40">
                    {companyName && (
                      <div className="px-4 py-2 text-sky-300 text-sm font-semibold truncate border-b border-slate-700" title={companyName}>
                        {companyName}
                      </div>
                    )}
                    {isAdmin && layoutContext && (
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
                    <button
                      role="menuitem"
                      onClick={() => { setMenuOpen(false); i18n.changeLanguage(nextLang); }}
                      className="w-full text-left px-4 py-2 min-h-11 text-sm text-white hover:bg-slate-700 transition"
                    >
                      {t('pos:gear.language')}: {nextLang === 'en' ? 'English' : 'Italiano'}
                    </button>
                  </div>
                )}
              </div>
          )}
          <button onClick={onLogout} className="btn btn-danger btn-sm min-h-11 min-w-11">
            {t('common:buttons.logout')}
          </button>
        </div>
      </div>

      {/* Active Tab indicator */}
      {activeTab && (
        <div className="bg-sky-800 p-2 rounded-md my-2 mx-4 text-center border border-sky-600">
          <p className="font-bold text-sky-200">{t('pos:order.loadedTab', { name: activeTab.name })}</p>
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
