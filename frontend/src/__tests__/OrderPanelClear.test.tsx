import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { OrderPanel } from '../../components/OrderPanel';
// Real i18n singleton (house pattern, cf. PaymentModal.test.tsx): the gear-menu
// language toggle reads i18n.language and calls i18n.changeLanguage directly.
import i18n from '../i18n';
import type { OrderItem, Tab, User, TaxSettings } from '@shared/types';

// Regression guard for the POS-cart Clear button: the fat-finger confirm must
// be inline (two-tap), not window.confirm — dialog suppression (kiosk WebViews,
// CDP automation) silently returns false from confirm() and made the button a
// dead no-op. First tap arms the confirm row; only the explicit confirm (Yes)
// wipes — the question itself is plain text and must never fire the action.

// Minimal t: return the key, interpolating only the {{name}} slot so tests can
// assert that a rendered name (e.g. the loaded tab) is actually visible.
// vi.hoisted so the vi.mock factory below can close over it safely.
const { t } = vi.hoisted(() => ({
  t: (key: string, opts?: Record<string, unknown>) =>
    (opts as { name?: string } | undefined)?.name !== undefined
      ? `${key} ${String((opts as { name: unknown }).name)}`
      : key,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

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

// Gear-menu language toggle tests assume the UI starts in Italian.
beforeAll(async () => {
  await i18n.changeLanguage('it');
});

describe('OrderPanel Clear button (two-tap confirm)', () => {
  it('first tap arms the inline confirm instead of clearing', () => {
    render(<OrderPanel {...baseProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'pos:cart.clearOrder' }));

    expect(baseProps.onClearOrder).not.toHaveBeenCalled();
    // Confirm row is now visible.
    expect(
      screen.getByText('pos:cart.clearOrderConfirm')
    ).toBeInTheDocument();
  });

  it('the confirm fires the clear only from the explicit Yes button', () => {
    render(<OrderPanel {...baseProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'pos:cart.clearOrder' }));

    // The question is plain text, not the control that fires the action.
    expect(
      screen.queryByRole('button', { name: 'pos:cart.clearOrderConfirm' })
    ).toBeNull();
    fireEvent.click(screen.getByText('pos:cart.clearOrderConfirm'));
    expect(baseProps.onClearOrder).not.toHaveBeenCalled();

    // Cancel disarms without clearing.
    fireEvent.click(
      screen.getByRole('button', { name: 'common:confirmation.cancel' })
    );
    expect(baseProps.onClearOrder).not.toHaveBeenCalled();

    // Only the Yes button wipes the cart.
    fireEvent.click(screen.getByRole('button', { name: 'pos:cart.clearOrder' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'common:confirmation.yes' })
    );
    expect(baseProps.onClearOrder).toHaveBeenCalledTimes(1);
  });

  it('never renders a Clear button when the cart is empty', () => {
    render(<OrderPanel {...baseProps} orderItems={[]} />);

    expect(screen.queryByRole('button', { name: 'pos:cart.clearOrder' })).toBeNull();
  });
});

describe('OrderPanel gear menu (admin gating + language toggle)', () => {
  const openGear = () => {
    fireEvent.click(screen.getByRole('button', { name: 'pos:gear.menu' }));
  };

  it('hides Pannello Admin for cashiers even when the gear menu is shown', () => {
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

  it('offers a language item that shows the target language and toggles it', async () => {
    render(<OrderPanel {...baseProps} companyName="Acme" />);

    openGear();

    // Currently 'it' → the item offers English.
    const languageItem = screen.getByRole('menuitem', {
      name: 'pos:gear.language: English',
    });
    fireEvent.click(languageItem);

    // The toggle really flips the app language it → en.
    await waitFor(() => expect(i18n.language).toBe('en'));
    // Menu closes after toggling.
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('OrderPanel loaded tab (bug 006)', () => {
  it('shows the loaded tab name in the panel via order.loadedTab', () => {
    render(<OrderPanel {...baseProps} activeTab={tab} />);

    expect(screen.getByText('pos:order.loadedTab Tavolo 5')).toBeInTheDocument();
  });
});
