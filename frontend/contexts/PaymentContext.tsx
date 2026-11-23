import React, { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { processPayment } from '../services/transactionService';
import { useSessionContext } from './SessionContext';
import { useOrderContext } from './OrderContext';
import { useGlobalDataContext } from './GlobalDataContext';
import { useUIStateContext } from './UIStateContext';
import { useToast } from './ToastContext';
import { apiUrl, getAuthHeaders } from '../services/apiBase';
import { computeOrderTotals } from '../utils/orderTotals';
import { subtractQuantities } from '../utils/splitPayment';
import type { OrderItem, PaymentDocumentChoice, TransactionDocumentInfo } from '../../shared/types';

interface PaymentContextType {
  handleConfirmPayment: (paymentMethod: string, tip: number, discount: number, discountReason: string, idempotencyKey: string, issueReceipt?: boolean, documentChoice?: PaymentDocumentChoice, invoiceCustomerId?: number) => Promise<void>;
  handleConfirmPartialPayment: (paymentMethod: string, items: OrderItem[], tip: number, idempotencyKey: string, issueReceipt?: boolean, documentChoice?: PaymentDocumentChoice, invoiceCustomerId?: number) => Promise<boolean>;
}

const PaymentContext = createContext<PaymentContextType | undefined>(undefined);

interface PaymentProviderProps {
  children: React.ReactNode;
}

async function downloadDocumentPdf(pdfUrl: string, filename: string): Promise<boolean> {
  try {
    const response = await fetch(apiUrl(pdfUrl), {
      headers: getAuthHeaders(),
      credentials: 'include',
    });
    if (!response.ok) {
      return false;
    }
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.URL.revokeObjectURL(url);
    return true;
  } catch (error) {
    console.error('Failed to auto-download document PDF', error);
    return false;
  }
}

export const PaymentProvider: React.FC<PaymentProviderProps> = ({ children }) => {
  const { t } = useTranslation();
  const { currentUser, assignedTillId } = useSessionContext();
  const { orderItems, setOrderItems, clearOrder, activeTab, activeTableCheck } = useOrderContext();
  const { appData, currentTillName } = useGlobalDataContext();
  const { setIsPaymentModalOpen } = useUIStateContext();
  const { addToast } = useToast();

  // Shared payment path for both full-cart and partial (split) payments.
  // itemsToPay is what this transaction charges; closeWhenDone tells the full
  // flow (clear + close modal) apart from the partial one (caller decides).
  const executePayment = async (
    itemsToPay: OrderItem[],
    paymentMethod: string,
    tip: number,
    discount: number,
    discountReason: string,
    idempotencyKey: string,
    issueReceipt?: boolean,
    documentChoice?: PaymentDocumentChoice,
    invoiceCustomerId?: number
  ): Promise<boolean> => {
    // Toast, not alert(): kiosk WebViews suppress native dialogs and raw
    // browser alerts are untranslated/undismissible UI. Toasts survive.
    if (!currentUser) {
      addToast(t('errors:api.auth.authenticationFailed'), 'error', 7000);
      return false;
    }

    // Check if till is assigned before attempting payment
    if (!assignedTillId) {
      addToast(t('errors:api.transactions.noTillAssigned'), 'error', 7000);
      return false;
    }

    if (!appData.settings) {
      addToast(t('errors:general.loadFailed'), 'error', 7000);
      return false;
    }

    try {
      // Same validated computation the payment modal displays — what the user
      // sees is exactly what is charged (invalid items excluded, tax rates
      // coerced to 0 instead of NaN-poisoning the totals).
      const { subtotal, tax } = computeOrderTotals(itemsToPay, appData.settings.tax);

      // Validate that all items have names before saving transaction
      const validItems = itemsToPay.filter(item => item.name && item.name.trim() !== '');
      let itemsToSave = itemsToPay;

      if (validItems.length !== itemsToPay.length) {
        console.warn(t('paymentContext.invalidItemNames'));
        // Fix items without names
        itemsToSave = itemsToPay.map(item => ({
          ...item,
          name: item.name && item.name.trim() !== '' ? item.name : t('paymentContext.itemFallbackName', { variantId: item.variantId })
        }));
      }

      // Use atomic payment processing - handles transaction + stock + session + tab in one call
      // If ANY step fails, ALL changes are rolled back
      const result = await processPayment({
        items: itemsToSave,
        subtotal: subtotal,
        tax: tax,
        tip: tip,
        paymentMethod: paymentMethod,
        userId: currentUser.id,
        userName: currentUser.name,
        tillId: assignedTillId,
        tillName: currentTillName,
        discount: discount,
        discountReason: discountReason || undefined,
        activeTabId: activeTab?.id,
        activeTableCheckId: activeTableCheck?.id,
        idempotencyKey: idempotencyKey,
        issueReceipt: issueReceipt,
        issueDocument: documentChoice,
        invoiceCustomerId: invoiceCustomerId
      });

      // process-payment returns receipt/invoice as TransactionDocumentInfo
      const issuedDocument: TransactionDocumentInfo | null =
        result.invoice ?? result.receipt ?? null;
      const isInvoice = Boolean(result.invoice);
      const requestedDocument: PaymentDocumentChoice = documentChoice ?? (issueReceipt ? 'receipt' : 'none');

      if (issuedDocument) {
        if (issuedDocument.status === 'queued') {
          addToast(t(isInvoice ? 'paymentContext.paymentSuccessInvoiceQueued' : 'paymentContext.paymentSuccessReceiptQueued'), 'info', 7000);
        } else if (issuedDocument.status === 'draft') {
          addToast(t(isInvoice ? 'paymentContext.paymentSuccessInvoiceDraft' : 'paymentContext.paymentSuccessReceiptDraft'), 'info', 7000);
        } else {
          addToast(
            t('paymentContext.paymentSuccessWithDocument', {
              documentType: t(isInvoice ? 'paymentContext.documentTypeInvoice' : 'paymentContext.documentTypeReceipt'),
              documentNumber: issuedDocument.number || '',
            }),
            'success',
            7000
          );
          if (issuedDocument.pdfUrl) {
            // Invoice numbers contain '/' (Italian "n/year" format) - keep the
            // download filename filesystem-safe
            const safeName = (issuedDocument.number || 'document').replace(/[^a-zA-Z0-9._-]/g, '-');
            void downloadDocumentPdf(issuedDocument.pdfUrl, `${safeName}.pdf`).then((downloaded) => {
              if (!downloaded) {
                addToast(t('paymentContext.documentDownloadFailed'), 'warning', 6000);
              }
            });
          }
        }
      } else if (requestedDocument !== 'none') {
        // Payment succeeded but the requested document was not issued - tell the
        // user instead of letting them believe it was
        addToast(t(requestedDocument === 'invoice' ? 'paymentContext.paymentSuccessInvoiceError' : 'paymentContext.paymentSuccessReceiptError'), 'warning', 8000);
      }

      return true;
    } catch (error) {
      console.error(t('paymentContext.paymentProcessingFailed'), error);
      // Surface the backend message (e.g. INSUFFICIENT_STOCK) as a toast:
      // alert() renders nothing in kiosk WebViews (see OrderPanel comment).
      addToast(error instanceof Error ? error.message : t('paymentContext.paymentProcessingFailedMessage'), 'error', 7000);
      // Keep the modal open so the user can try again or cancel
      return false;
    }
  };

  const handleConfirmPayment = async (paymentMethod: string, tip: number, discount: number, discountReason: string, idempotencyKey: string, issueReceipt?: boolean, documentChoice?: PaymentDocumentChoice, invoiceCustomerId?: number) => {
    const paid = await executePayment(orderItems, paymentMethod, tip, discount, discountReason, idempotencyKey, issueReceipt, documentChoice, invoiceCustomerId);
    if (!paid) return;
    clearOrder(false);
    setIsPaymentModalOpen(false);
  };

  // Split payment: charge the given subset now, then shrink the cart to the
  // unpaid remainder. Full remainder → clear like a normal payment; partial →
  // keep the modal open so the rest can be paid. orderItems comes from the
  // context value at call time, never a stale closure.
  const handleConfirmPartialPayment = async (paymentMethod: string, items: OrderItem[], tip: number, idempotencyKey: string, issueReceipt?: boolean, documentChoice?: PaymentDocumentChoice, invoiceCustomerId?: number): Promise<boolean> => {
    const paid = await executePayment(items, paymentMethod, tip, 0, '', idempotencyKey, issueReceipt, documentChoice, invoiceCustomerId);
    if (!paid) return false;

    const remainder = subtractQuantities(orderItems, items);
    if (remainder.length === 0) {
      clearOrder(false);
      setIsPaymentModalOpen(false);
    } else {
      setOrderItems(remainder);
    }
    return true;
  };

  const value: PaymentContextType = {
    handleConfirmPayment,
    handleConfirmPartialPayment
  };

  return (
    <PaymentContext.Provider value={value}>
      {children}
    </PaymentContext.Provider>
  );
};

export const usePaymentContext = () => {
  const { t } = useTranslation();
  const context = useContext(PaymentContext);
  if (context === undefined) {
    throw new Error(t('paymentContext.contextError'));
  }
  return context;
};
