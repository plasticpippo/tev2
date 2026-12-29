import { db } from '../db';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { generateNextReceiptNumberWithTx } from './receiptNumberService';
import { withDocumentTransactionLock } from './documentLock';
import { addToQueue } from './receiptQueueService';
import { toReceiptDTO } from '../types/receipt';
import { renderReceiptPDF, prepareReceiptTemplateData } from './receiptTemplateService';
import { savePDFToStorage } from './pdfService';
import { getLogoUrl } from './logoUploadService';
import { sendReceiptEmail, calculateTaxBreakdown } from './receiptService';
import { logInfo, logError } from '../utils/logger';

interface CreateReceiptFromPaymentOptions {
  transactionId: number;
  userId: number;
  issueMode: 'immediate' | 'draft';
  customerEmail?: string;
}

interface ReceiptCreationResult {
  receipt: {
    id: number;
    number?: string;
    status: string;
    pdfUrl?: string;
  };
}

export async function canIssueReceiptFromPaymentModal(): Promise<boolean> {
  const settings = await db.settings.findFirst();
  return settings?.allowReceiptFromPaymentModal ?? true;
}

export async function getUserReceiptPreference(userId: number): Promise<'immediate' | 'draft' | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { receiptFromPaymentDefault: true },
  });

  if (user?.receiptFromPaymentDefault !== null && user?.receiptFromPaymentDefault !== undefined) {
    return user.receiptFromPaymentDefault ? 'immediate' : 'draft';
  }

  const settings = await db.settings.findFirst();
  if (settings?.receiptIssueMode) {
    return settings.receiptIssueMode as 'immediate' | 'draft';
  }

  return 'immediate';
}

export async function createReceiptFromPayment(
  options: CreateReceiptFromPaymentOptions
): Promise<ReceiptCreationResult> {
  const { transactionId, userId, issueMode } = options;

  const transaction = await db.transaction.findUnique({
    where: { id: transactionId },
  });

  if (!transaction) {
    throw new Error('Transaction not found');
  }

  const settings = await db.settings.findFirst();
  const taxMode = (settings?.taxMode || 'exclusive') as 'inclusive' | 'exclusive' | 'none';

  // For PDF generation, we need an absolute URL for the logo
  // Puppeteer can't load relative URLs when generating PDFs
  let logoPath: string | null = null;
  if (settings?.businessLogoPath) {
    const baseUrl = process.env.URL || 'http://localhost:3001';
    const relativeLogoPath = getLogoUrl(settings.businessLogoPath);
    logoPath = `${baseUrl}${relativeLogoPath}`;
  }

  const businessSnapshot = {
    name: settings?.businessName || '',
    address: settings?.businessAddress,
    city: settings?.businessCity,
    postalCode: settings?.businessPostalCode,
    country: settings?.businessCountry,
    phone: settings?.businessPhone,
    email: settings?.businessEmail,
    vatNumber: settings?.vatNumber,
    logoPath,
    legalText: settings?.businessLegalText,
  };

  const items = typeof transaction.items === 'string' 
    ? JSON.parse(transaction.items) 
    : transaction.items;

  const itemsSnapshot = items.map((item: any) => ({
    id: item.id,
    variantId: item.variantId,
    productId: item.productId,
    name: item.name,
    price: Number(item.price),
    quantity: item.quantity,
    taxRateId: item.taxRateId,
    taxRateName: item.taxRateName || 'Standard',
    // Default to 22% only when the rate is missing entirely; an explicit 0%
    // (exempt) must survive as 0, not fall back to the default
    taxRatePercent: item.taxRatePercent ?? Math.round((item.effectiveTaxRate ?? 0.22) * 100),
    discountFactor: typeof item.discountFactor === 'number' && item.discountFactor >= 0 && item.discountFactor <= 1 ? item.discountFactor : 1,
  }));

  // Shared with the draft-receipt path - keeps rate names containing '-' intact
  // (the previous local copy encoded name+percent into a string key and split
  // it back apart, corrupting names like "IVA-10")
  const taxBreakdown = calculateTaxBreakdown(items, taxMode, Number(transaction.subtotal), Number(transaction.tax)) ?? [];

  const { receipt, preExisting } = await withDocumentTransactionLock(transactionId, async (tx) => {
    const existingReceipt = await tx.receipt.findFirst({
      where: { transactionId },
    });

    if (existingReceipt) {
      return { receipt: existingReceipt, preExisting: true };
    }

    // A sale can carry a receipt OR an invoice, never both
    const existingInvoice = await tx.invoice.findUnique({
      where: { transactionId },
    });

    if (existingInvoice) {
      throw new Error('Invoice already exists for this transaction');
    }

    if (issueMode === 'immediate') {
      const receiptNumber = await generateNextReceiptNumberWithTx(tx, transaction.tenantId);

      return {
        preExisting: false,
        receipt: await tx.receipt.create({
          data: {
            tenantId: transaction.tenantId,
            receiptNumber,
            transactionId,
            status: 'issued',
            businessSnapshot: businessSnapshot as any,
            customerSnapshot: Prisma.DbNull,
            subtotal: transaction.subtotal,
            tax: transaction.tax,
            taxBreakdown: taxBreakdown as any,
            discount: transaction.discount,
            discountReason: transaction.discountReason,
            tip: transaction.tip,
            total: transaction.total,
            paymentMethod: transaction.paymentMethod,
            itemsSnapshot: itemsSnapshot as any,
            issuedBy: userId,
            issuedAt: new Date(),
            issuedFromPaymentModal: true,
            generationStatus: 'pending',
            version: 0,
          },
        }),
      };
    }

    return {
      preExisting: false,
      receipt: await tx.receipt.create({
        data: {
          tenantId: transaction.tenantId,
          receiptNumber: `DRAFT-${randomUUID()}`,
          transactionId,
          status: 'draft',
          businessSnapshot: businessSnapshot as any,
          customerSnapshot: Prisma.DbNull,
          subtotal: transaction.subtotal,
          tax: transaction.tax,
          taxBreakdown: taxBreakdown as any,
          discount: transaction.discount,
          discountReason: transaction.discountReason,
          tip: transaction.tip,
          total: transaction.total,
          paymentMethod: transaction.paymentMethod,
          itemsSnapshot: itemsSnapshot as any,
          issuedBy: userId,
          issuedFromPaymentModal: true,
          generationStatus: 'pending',
          version: 0,
        },
      }),
    };
  }).catch(async (error): Promise<{ receipt: Prisma.ReceiptGetPayload<{}>; preExisting: boolean }> => {
    // Lost a race with a concurrent creation for the same transaction -
    // report the winner (idempotent double-submit), mirror invoiceService
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const existing = await db.receipt.findUnique({ where: { transactionId } });
      if (existing) {
        return { receipt: existing, preExisting: true };
      }
    }
    throw error;
  });

  if (preExisting) {
    return {
      receipt: {
        id: receipt.id,
        number: receipt.receiptNumber,
        status: receipt.status,
        pdfUrl: receipt.pdfPath ? `/api/receipts/${receipt.id}/pdf` : undefined,
      },
    };
  }

  if (issueMode === 'immediate') {
    try {
      const receiptDTO = toReceiptDTO(receipt);
      const templateData = prepareReceiptTemplateData(receiptDTO);
      const pdfResult = await renderReceiptPDF(templateData);
      await savePDFToStorage(pdfResult.buffer, pdfResult.filename);

      const updatedReceipt = await db.receipt.update({
        where: { id: receipt.id },
        data: {
          pdfPath: pdfResult.filename,
          pdfGeneratedAt: pdfResult.generatedAt,
          generationStatus: 'completed',
          version: { increment: 1 },
        },
      });

      triggerAutoEmail(updatedReceipt.id, options.customerEmail, undefined).catch(() => {});

      return {
        receipt: {
          id: updatedReceipt.id,
          number: updatedReceipt.receiptNumber,
          status: 'issued',
          pdfUrl: `/api/receipts/${updatedReceipt.id}/pdf`,
        },
      };
    } catch (pdfError) {
      console.error('Failed to generate PDF immediately, queuing for retry:', pdfError);

      await addToQueue(receipt.id);

      triggerAutoEmail(receipt.id, options.customerEmail, undefined).catch(() => {});

      return {
        receipt: {
          id: receipt.id,
          number: receipt.receiptNumber,
          status: 'queued',
        },
      };
    }
  }

  return {
    receipt: {
      id: receipt.id,
      status: 'draft',
    },
  };
}

async function triggerAutoEmail(
  receiptId: number,
  customerEmail: string | undefined,
  customerName: string | undefined,
  correlationId?: string
): Promise<void> {
  if (!customerEmail) return;

  try {
    const settings = await db.settings.findFirst();
    if (!settings?.autoEmailReceipts || !settings.emailEnabled) return;

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(customerEmail)) return;

    await sendReceiptEmail(receiptId, { email: customerEmail }, 0);

    logInfo('Auto-email queued for receipt', {
      receiptId,
      recipientEmail: customerEmail,
      correlationId,
    });
  } catch (error) {
    logError('Failed to auto-email receipt', {
      receiptId,
      error: error instanceof Error ? error.message : 'Unknown error',
      correlationId,
    });
  }
}

export const paymentModalReceiptService = {
  canIssueReceiptFromPaymentModal,
  getUserReceiptPreference,
  createReceiptFromPayment,
};
