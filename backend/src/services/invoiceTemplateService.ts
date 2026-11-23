import { generateInvoicePDF } from './pdfService';
import { InvoiceTemplateData, INVOICE_PDF_OPTIONS } from '../types/pdf';
import type { InvoiceResponseDTO } from '../types/invoice';
import { multiplyMoney, roundMoney, allocateLineTotals } from '../utils/money';

type TemplateStatus = InvoiceTemplateData['invoice']['status'];

/**
 * Maps the internal InvoiceStatus to the status vocabulary the
 * invoice-main template understands (drives watermark/stamp/badge).
 */
function toTemplateStatus(status: InvoiceResponseDTO['status']): TemplateStatus {
  switch (status) {
    case 'issued':
      return 'sent';
    case 'voided':
      return 'cancelled';
    case 'issuing':
    case 'draft':
    default:
      return 'draft';
  }
}

export function prepareInvoiceTemplateData(
  invoice: InvoiceResponseDTO,
  locale: string = 'en',
  currency: string = 'EUR'
): InvoiceTemplateData {
  const business = invoice.businessSnapshot as {
    name?: string;
    address?: string | null;
    city?: string | null;
    postalCode?: string | null;
    country?: string | null;
    phone?: string | null;
    email?: string | null;
    vatNumber?: string | null;
    logoPath?: string | null;
    legalText?: string | null;
  };

  const customer = invoice.customerSnapshot;

  // Issue 12: allocate the rounding residual onto the largest line so the
  // printed line totals sum exactly to the stored (paid) subtotal
  const storedSubtotal = Number(invoice.subtotal);
  const rawTotals = invoice.itemsSnapshot.map((item) => {
    // Same guard as receiptService.calculateTaxBreakdown: items carry the
    // server-computed paid-split factor, so line totals reflect the amount
    // actually paid (the stored subtotal). Unit price stays undiscounted.
    const discountFactor =
      typeof item.discountFactor === 'number' && item.discountFactor >= 0 && item.discountFactor <= 1
        ? item.discountFactor
        : 1;
    const lineTotal = multiplyMoney(Number(item.price), item.quantity);
    return discountFactor === 1 ? lineTotal : roundMoney(multiplyMoney(lineTotal, discountFactor));
  });
  const allocatedTotals = storedSubtotal > 0 ? allocateLineTotals(rawTotals, storedSubtotal) : rawTotals;

  const items = invoice.itemsSnapshot.map((item, idx) => {
    return {
      name: item.name,
      quantity: item.quantity,
      price: Number(item.price),
      total: allocatedTotals[idx],
      taxRateName: item.taxRateName,
      taxRatePercent: item.taxRatePercent,
    };
  });

  return {
    invoice: {
      invoiceNumber: invoice.invoiceNumber,
      issueDate: (invoice.issuedAt || invoice.createdAt).toISOString(),
      dueDate: invoice.dueDate ? invoice.dueDate.toISOString() : null,
      status: toTemplateStatus(invoice.status),
      business: {
        name: business.name ?? '',
        address: business.address ?? null,
        city: business.city ?? null,
        postalCode: business.postalCode ?? null,
        country: business.country ?? null,
        phone: business.phone ?? null,
        email: business.email ?? null,
        vatNumber: business.vatNumber ?? null,
        logoPath: business.logoPath ?? null,
      },
      customer: customer
        ? {
            name: customer.name,
            email: customer.email,
            phone: customer.phone,
            vatNumber: customer.vatNumber,
            address: customer.address,
            city: customer.city,
            postalCode: customer.postalCode,
            country: customer.country,
          }
        : null,
      items,
      subtotal: Number(invoice.subtotal),
      tax: Number(invoice.tax),
      taxBreakdown: invoice.taxBreakdown,
      discount: Number(invoice.discount),
      discountReason: invoice.discountReason,
      total: Number(invoice.total),
      paymentMethod: invoice.paymentMethod,
      notes: invoice.notes,
      legalText: business.legalText ?? null,
      paymentInstructions: null,
    },
    locale,
    currency,
  };
}

export { generateInvoicePDF, INVOICE_PDF_OPTIONS };
