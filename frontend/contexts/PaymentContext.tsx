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
import type { PaymentDocumentChoice, TransactionDocumentInfo } from '../../shared/types';

interface PaymentContextType {
  handleConfirmPayment: (paymentMethod: string, tip: number, discount: number, discountReason: string, idempotencyKey: string, issueReceipt?: boolean, documentChoice?: PaymentDocumentChoice, invoiceCustomerId?: number) => Promise<void>;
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
  const { orderItems, clearOrder, activeTab, activeTableCheck } = useOrderContext();
  const { appData, currentTillName } = useGlobalDataContext();
  const { setIsPaymentModalOpen } = useUIStateContext();
  const { addToast } = useToast();

  const handleConfirmPayment = async (paymentMethod: string, tip: number, discount: number, discountReason: string, idempotencyKey: string, issueReceipt?: boolean, documentChoice?: PaymentDocumentChoice, invoiceCustomerId?: number) => {
    // Check if user is logged in
    if (!currentUser) {
      alert(t('errors.api.auth.authenticationFailed'));
      return;
    }

    // Check if till is assigned before attempting payment
    if (!assignedTillId) {
      alert(t('errors.api.transactions.noTillAssigned'));
      return;
    }

    if (!appData.settings) {
      alert(t('errors.general.loadFailed'));
      return;
    }

    try {
      // Same validated computation the payment modal displays — what the user
      // sees is exactly what is charged (invalid items excluded, tax rates
      // coerced to 0 instead of NaN-poisoning the totals).
      const { subtotal, tax } = computeOrderTotals(orderItems, appData.settings.tax);

      // Validate that all items have names before saving transaction
      const validItems = orderItems.filter(item => item.name && item.name.trim() !== '');
      let itemsToSave = orderItems;
      
      if (validItems.length !== orderItems.length) {
        console.warn(t('paymentContext.invalidItemNames'));
        // Fix items without names
        itemsToSave = orderItems.map(item => ({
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

    clearOrder(false);
    setIsPaymentModalOpen(false);
    } catch (error) {
      console.error(t('paymentContext.paymentProcessingFailed'), error);
      alert(error instanceof Error ? error.message : t('paymentContext.paymentProcessingFailedMessage'));
      // Keep the modal open so the user can try again or cancel
    }
  };

  const value: PaymentContextType = {
    handleConfirmPayment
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
