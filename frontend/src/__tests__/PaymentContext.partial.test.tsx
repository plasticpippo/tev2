import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi, beforeAll, beforeEach, describe, it, expect } from 'vitest';
import { PaymentProvider, usePaymentContext } from '../../contexts/PaymentContext';
import { processPayment } from '../../services/transactionService';
import { captureOfflineSale, checkOfflineSaleGate, isOffline } from '../../utils/offline';
import { getOfflineCatalog } from '../../utils/offlineStore';
import type { OrderItem } from '../../../shared/types';

// Initialize react-i18next explicitly: nothing else in this file's import
// graph pulls in the i18n module.
import i18n from '../i18n';

beforeAll(async () => {
  await i18n.loadNamespaces('pos');
});

vi.mock('../../services/transactionService', () => ({
  processPayment: vi.fn(),
}));

// Offline utils mocked so the offline queue path is deterministic; defaults
// keep the online-path tests below on the regular flow.
vi.mock('../../utils/offline', () => ({
  isOffline: vi.fn(() => false),
  checkOfflineSaleGate: vi.fn(),
  captureOfflineSale: vi.fn(),
}));
vi.mock('../../utils/offlineStore', () => ({
  getOfflineCatalog: vi.fn(),
}));

vi.mock('../../contexts/SessionContext', () => ({
  useSessionContext: () => ({
    currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'Admin', role: 'Admin' },
    assignedTillId: 1,
  }),
}));

// Cart state is a plain mutable so tests can seed the cart before rendering.
let mockOrderItems: OrderItem[] = [];
let mockActiveTab: object | null = null;
const setOrderItems = vi.fn((updaterOrValue: OrderItem[] | ((prev: OrderItem[]) => OrderItem[])) => {
  mockOrderItems = typeof updaterOrValue === 'function' ? updaterOrValue(mockOrderItems) : updaterOrValue;
});
const clearOrder = vi.fn();

vi.mock('../../contexts/OrderContext', () => ({
  useOrderContext: () => ({
    get orderItems() { return mockOrderItems; },
    setOrderItems,
    clearOrder,
    get activeTab() { return mockActiveTab; },
    activeTableCheck: null,
  }),
}));

vi.mock('../../contexts/GlobalDataContext', () => ({
  useGlobalDataContext: () => ({
    appData: { settings: { tax: { mode: 'inclusive' } } },
    currentTillName: 'Till 1',
  }),
}));

const setIsPaymentModalOpen = vi.fn();
vi.mock('../../contexts/UIStateContext', () => ({
  useUIStateContext: () => ({ setIsPaymentModalOpen }),
}));

const addToast = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast }),
}));

const item = (id: string, qty: number, price = 10): OrderItem => ({
  id,
  variantId: 1,
  productId: 1,
  name: `Item ${id}`,
  price,
  quantity: qty,
  effectiveTaxRate: 0,
  taxRateId: null as unknown as number,
  taxRateName: null as unknown as string,
  taxRatePercent: null as unknown as number,
});

// Probe: calls handleConfirmPartialPayment with the ids passed via data
// attribute and reports the returned boolean in the DOM.
const Probe: React.FC<{ payIds: string[] }> = ({ payIds }) => {
  const { handleConfirmPartialPayment, handleConfirmPayment } = usePaymentContext();
  const [result, setResult] = React.useState<string>('');
  return (
    <div>
      <button
        onClick={async () => {
          const items = mockOrderItems.filter(i => payIds.includes(i.id));
          const ok = await handleConfirmPartialPayment('cash', items, 0, 'test-key');
          setResult(ok ? 'true' : 'false');
        }}
      >
        pay
      </button>
      <button
        onClick={async () => {
          await handleConfirmPayment('Cash', 0, 0, '', 'offline-key');
          setResult('confirmed');
        }}
      >
        confirm
      </button>
      <span data-testid="result">{result}</span>
    </div>
  );
};

const renderProvider = (payIds: string[]) =>
  render(<PaymentProvider><Probe payIds={payIds} /></PaymentProvider>);

describe('queueOfflinePayment (offline capture)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refuses to queue a table-bound cart and fires the settle toast', async () => {
    // Once-only so the implementation default (offline=false) is restored for
    // the online-path suites below.
    vi.mocked(isOffline).mockReturnValueOnce(true);
    mockActiveTab = { id: 'tab-1' };
    mockOrderItems = [item('a', 2)];
    renderProvider(['a']);

    fireEvent.click(screen.getByRole('button', { name: 'confirm' }));

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('confirmed'));
    expect(addToast).toHaveBeenCalledWith('Connection required to settle the check', 'error', 7000);
    expect(vi.mocked(captureOfflineSale)).not.toHaveBeenCalled();
    expect(vi.mocked(checkOfflineSaleGate)).not.toHaveBeenCalled();
    expect(clearOrder).not.toHaveBeenCalled();
    expect(setIsPaymentModalOpen).not.toHaveBeenCalled();
  });
});

describe('handleConfirmPartialPayment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(processPayment).mockResolvedValue({ transaction: { id: 1 } } as never);
  });

  it('pays the subset, shrinks the cart to the remainder, keeps the modal open', async () => {
    mockOrderItems = [item('a', 2), item('b', 1, 5)];
    renderProvider(['a']);

    fireEvent.click(screen.getByRole('button', { name: 'pay' }));

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('true'));
    // Only line 'a' was charged
    expect(vi.mocked(processPayment).mock.calls[0][0]).toMatchObject({ tip: 0, discount: 0 });
    const savedItems = vi.mocked(processPayment).mock.calls[0][0].items;
    expect(savedItems).toHaveLength(1);
    expect(savedItems[0].id).toBe('a');
    // Cart shrunk by the paid quantity; modal stays open
    expect(setOrderItems).toHaveBeenCalledWith([expect.objectContaining({ id: 'b', quantity: 1 })]);
    expect(clearOrder).not.toHaveBeenCalled();
    expect(setIsPaymentModalOpen).not.toHaveBeenCalled();
  });

  it('clears the order and closes the modal when the payment covers everything', async () => {
    mockOrderItems = [item('a', 1), item('b', 1, 5)];
    renderProvider(['a', 'b']);

    fireEvent.click(screen.getByRole('button', { name: 'pay' }));

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('true'));
    expect(clearOrder).toHaveBeenCalledWith(false);
    expect(setIsPaymentModalOpen).toHaveBeenCalledWith(false);
    expect(setOrderItems).not.toHaveBeenCalled();
  });

  it('returns false and touches nothing when the payment fails', async () => {
    vi.mocked(processPayment).mockRejectedValueOnce(new Error('declined'));
    mockOrderItems = [item('a', 2)];
    renderProvider(['a']);

    fireEvent.click(screen.getByRole('button', { name: 'pay' }));

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('false'));
    expect(setOrderItems).not.toHaveBeenCalled();
    expect(clearOrder).not.toHaveBeenCalled();
    expect(setIsPaymentModalOpen).not.toHaveBeenCalled();
  });
});
