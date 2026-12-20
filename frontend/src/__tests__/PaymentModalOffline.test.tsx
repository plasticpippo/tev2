import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, describe, it, expect, beforeAll, afterEach } from 'vitest';
import { PaymentModal } from '../../components/PaymentModal';
import { ToastProvider } from '../../contexts/ToastContext';
import type { OrderItem, TaxSettings } from '../../../shared/types';
import i18n from '../i18n';

// CONTRACT-offline-mode §9 — PaymentModal offline mode: cash/recorded-card
// only, document controls disabled with inline reason, "Sell (offline)"
// confirm labels, split/table settlement blocked, degraded table messaging.

beforeAll(async () => {
  await i18n.loadNamespaces('pos');
  await i18n.changeLanguage('en');
});

vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({ currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'Admin', role: 'Admin' } }),
}));

const orderItems: OrderItem[] = [
  {
    id: 'item-1',
    variantId: 1,
    productId: 1,
    name: 'Pizza',
    price: 10,
    quantity: 2,
    effectiveTaxRate: 0.22,
    taxRateId: null,
    taxRateName: 'Standard',
    taxRatePercent: 22,
  },
];

const taxSettings: TaxSettings = { mode: 'inclusive' };

const baseProps = {
  onClose: vi.fn(),
  orderItems,
  taxSettings,
  settings: null,
  onConfirmPayment: vi.fn(),
};

const renderModal = (props: Record<string, unknown> = {}) =>
  render(
    <ToastProvider>
      <PaymentModal {...baseProps} {...props} isOpen />
    </ToastProvider>
  );

// Flip the modal into offline mode through its own online/offline listener
// (same mechanism a real outage uses). jsdom keeps onLine=true, so the
// property override is needed for the state update to compute `offline`.
const goOffline = (): void => {
  Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
  fireEvent(window, new Event('offline'));
};

const goOnline = (): void => {
  Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  fireEvent(window, new Event('online'));
};

afterEach(goOnline);

describe('PaymentModal offline mode (cart flow)', () => {
  it('shows "Sell (offline)" confirm labels for cash and card', () => {
    renderModal();
    goOffline();
    expect(screen.getAllByRole('button', { name: 'Sell (offline)' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Pay with CASH' })).toBeNull();
  });

  it('disables document controls with an inline reason', () => {
    renderModal();
    goOffline();
    expect(screen.getByRole('button', { name: 'Receipt' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'None' })).toBeDisabled();
    expect(screen.getByText(/Documents need a connection/)).toBeInTheDocument();
  });

  it('hides the split-payment switcher (walk-in whole-cart sales only)', () => {
    renderModal({ onConfirmPartialPayment: vi.fn(async () => true) });
    expect(screen.getByRole('button', { name: 'Equal parts' })).toBeInTheDocument();
    goOffline();
    expect(screen.queryByRole('button', { name: 'Equal parts' })).toBeNull();
  });

  it('offline card is armed too: first press arms, second records the sale (T2)', () => {
    const onConfirmPayment = vi.fn();
    renderModal({ onConfirmPayment });
    goOffline();
    // Buttons: [0] = cash (opens the tender step), [1] = recorded card.
    fireEvent.click(screen.getAllByRole('button', { name: 'Sell (offline)' })[1]);
    // T2: every card path arms on the first press — nothing recorded yet.
    expect(onConfirmPayment).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm €20,00?' }));
    expect(onConfirmPayment).toHaveBeenCalledTimes(1);
    expect(onConfirmPayment.mock.calls[0][0]).toBe('Card');
  });

  it('offline cash goes through the tender step and confirms the charge', () => {
    const onConfirmPayment = vi.fn();
    renderModal({ onConfirmPayment });
    goOffline();
    fireEvent.click(screen.getAllByRole('button', { name: 'Sell (offline)' })[0]);
    // Tender step: quick amounts cover the total; the covering note confirms.
    const amount = screen.getByLabelText('Amount Received');
    fireEvent.change(amount, { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pay with CASH' }));
    expect(onConfirmPayment).toHaveBeenCalledTimes(1);
    expect(onConfirmPayment.mock.calls[0][0]).toBe('Cash');
  });

  it('keeps the normal labels and enabled documents while online', () => {
    renderModal();
    expect(screen.getByRole('button', { name: 'Pay with CASH' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Receipt' })).toBeEnabled();
  });
});

describe('PaymentModal offline mode (table flow)', () => {
  const tableProps = {
    tableOrder: { checkId: 'chk1', items: orderItems },
    onPayOrderItems: vi.fn(async () => null),
  };

  it('blocks settlement with the degraded message instead of confirm buttons', () => {
    renderModal(tableProps);
    goOffline();
    expect(screen.getByText('Connection required to settle the check')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sell (offline)' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pay with CASH' })).toBeNull();
  });

  it('table flow stays fully available while online', () => {
    renderModal(tableProps);
    expect(screen.getByRole('button', { name: 'Pay with CASH' })).toBeInTheDocument();
    expect(screen.queryByText('Connection required to settle the check')).toBeNull();
  });
});
