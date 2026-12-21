import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OrderPanel } from '../../components/OrderPanel';
import type { OrderItem, User, TaxSettings } from '@shared/types';

// Regression guard for the POS-cart Clear button: the fat-finger confirm must
// be inline (two-tap), not window.confirm — dialog suppression (kiosk WebViews,
// CDP automation) silently returns false from confirm() and made the button a
// dead no-op. First tap arms the confirm row; only the explicit confirm wipes.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('../src/i18n', () => ({ default: { t: (k: string) => k } }));

// FullscreenToggle reads persisted state + fullscreen APIs at mount.
vi.mock('../../components/FullscreenToggle', () => ({
  default: () => null,
}));

vi.mock('../../src/components/EditModeOverlay', () => ({
  EditModeOverlay: () => null,
}));

vi.mock('../../src/components/EditLayoutButton', () => ({
  EditLayoutButton: () => null,
}));

const taxSettings: TaxSettings = { mode: 'none' };

const cashier: User = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'tester',
  name: 'Tester',
  role: 'Cashier',
} as unknown as User;

const item: OrderItem = {
  id: 'oi1',
  variantId: 10,
  productId: 1,
  name: 'Beer',
  price: 4,
  quantity: 2,
  effectiveTaxRate: 10,
  taxRateId: null,
  taxRateName: 'VAT',
  taxRatePercent: 10,
};

const tab: Tab = {
  id: 1,
  name: 'Tavolo 5',
  items: [],
  createdAt: '2026-12-21T10:00:00Z',
  tillId: 1,
  tillName: 'Main',
  version: 1,
};

const baseProps = {
  orderItems: [item],
  user: cashier,
  taxSettings,
  onUpdateQuantity: vi.fn(),
  onClearOrder: vi.fn(),
  onPayment: vi.fn(),
  onLogout: vi.fn(),
  onOpenAdmin: vi.fn(),
  activeTab: null,
  onSaveTab: vi.fn(),
  onVoidTab: vi.fn(),
  activeTableCheck: null,
  onSaveCheck: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('OrderPanel Clear button (two-tap confirm)', () => {
  it('first tap arms the inline confirm instead of clearing', () => {
    render(<OrderPanel {...baseProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'pos:cart.clearOrder' }));

    expect(baseProps.onClearOrder).not.toHaveBeenCalled();
    // Confirm row is now visible.
    expect(
      screen.getByRole('button', { name: 'pos:cart.clearOrderConfirm' })
    ).toBeInTheDocument();
  });

  it('second tap on the confirm button clears the cart', () => {
    render(<OrderPanel {...baseProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'pos:cart.clearOrder' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'pos:cart.clearOrderConfirm' })
    );

    expect(baseProps.onClearOrder).toHaveBeenCalledTimes(1);
  });

  it('cancel disarms the confirm without clearing', () => {
    render(<OrderPanel {...baseProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'pos:cart.clearOrder' }));
    fireEvent.click(screen.getByRole('button', { name: 'common:buttons.cancel' }));
    // companyName shows the gear to non-admins — the exact bug-003 scenario.
    render(<OrderPanel {...baseProps} companyName="Acme" />);

    openGear();

    expect(screen.queryByRole('menuitem', { name: 'pos:admin.panel' })).toBeNull();
  });

  it('shows Pannello Admin for admins', () => {
    render(
      <OrderPanel
        {...baseProps}
        user={{ ...cashier, role: 'Admin' } as User}
      />
    );

    openGear();

    expect(
      screen.getByRole('menuitem', { name: 'pos:admin.panel' })
    ).toBeInTheDocument();
  });

    render(<OrderPanel {...baseProps} companyName="Acme" />);

    openGear();

    // Currently 'it' → the item offers English.
    const languageItem = screen.getByRole('menuitem', {
  it('shows the loaded tab name in the panel via order.loadedTab', () => {
    render(<OrderPanel {...baseProps} activeTab={tab} />);

    expect(screen.getByText('pos:order.loadedTab Tavolo 5')).toBeInTheDocument();
  });
});
