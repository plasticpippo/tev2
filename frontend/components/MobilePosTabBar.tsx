import React from 'react';
import { useTranslation } from 'react-i18next';

// Bottom tab bar for phone-size screens (< md). Shared by the product-grid
// view and the tables view: the first button's label switches with the active
// POS surface ("Products" vs "Tables"), the second is always the cart.

interface MobilePosTabBarProps {
  activeTab: 'grid' | 'cart';
  onTabChange: (tab: 'grid' | 'cart') => void;
  // Label of the first tab — the POS surface name, not hardcoded "Products".
  firstTabLabel: string;
  orderItemsCount: number;
}

export const MobilePosTabBar: React.FC<MobilePosTabBarProps> = ({
  activeTab, onTabChange, firstTabLabel, orderItemsCount,
}) => {
  const { t } = useTranslation('pos');

  return (
    <div className="flex-shrink-0 bg-slate-900 border-t border-slate-700">
      <div className="flex">
        <button
          onClick={() => onTabChange('grid')}
          aria-label={firstTabLabel}
          aria-pressed={activeTab === 'grid'}
          className={`flex-1 py-4 flex items-center justify-center gap-2 text-sm font-semibold transition ${
            activeTab === 'grid'
              ? 'bg-amber-600 text-white'
              : 'bg-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
          </svg>
          {firstTabLabel}
        </button>
        <button
          onClick={() => onTabChange('cart')}
          aria-label={t('cart.title', { defaultValue: 'Cart' })}
          aria-pressed={activeTab === 'cart'}
          className={`flex-1 py-4 flex items-center justify-center gap-2 text-sm font-semibold transition relative ${
            activeTab === 'cart'
              ? 'bg-amber-600 text-white'
              : 'bg-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
          </svg>
          {t('cart.title', { defaultValue: 'Cart' })}
          {orderItemsCount > 0 && (
            <span
              className="absolute -top-1 right-3 bg-red-500 text-white text-xs w-5 h-5 rounded-full flex items-center justify-center font-bold"
              aria-label={t('cart.items', { count: orderItemsCount })}
            >
              {orderItemsCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );
};
