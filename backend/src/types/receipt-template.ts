import { multiplyMoney, roundMoney, allocateLineTotals } from '../utils/money';

export interface ReceiptTemplateBusiness {
  name: string;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
  phone: string | null;
  email: string | null;
  vatNumber: string | null;
  logoPath?: string | null;
  legalText?: string | null;
}

export interface ReceiptTemplateCustomer {
  name: string;
  email: string | null;
  phone: string | null;
  vatNumber: string | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface ReceiptTemplateItem {
  name: string;
  quantity: number;
  price: number;
  total: number;
  taxRateId?: number;
  taxRateName?: string;
  taxRatePercent?: number;
}

export interface ReceiptTemplateTaxBreakdown {
  rateName: string;
  ratePercent: number;
  taxableAmount: number;
  taxAmount: number;
}

export type ReceiptTemplateStatus = 'draft' | 'issued' | 'voided' | 'emailed';

export interface ReceiptTemplateData {
  receipt: {
    receiptNumber: string;
    transactionRef?: string;
    status: ReceiptTemplateStatus;
    issuedAt: string | Date;
    business: ReceiptTemplateBusiness;
    customer: ReceiptTemplateCustomer | null;
    items: ReceiptTemplateItem[];
    subtotal: number;
    tax: number;
    taxBreakdown: ReceiptTemplateTaxBreakdown[] | null;
    discount: number;
    discountReason: string | null;
    tip: number;
    total: number;
    paymentMethod: string;
    notes: string | null;
    legalText?: string | null;
  };
  locale: string;
  currency: string;
  basePath?: string;
}

export interface ReceiptPDFOptions {
  format?: 'A4' | 'Letter' | 'Receipt';
  printBackground?: boolean;
  margin?: {
    top?: string;
    right?: string;
    bottom?: string;
    left?: string;
  };
}

export interface ReceiptPDFResult {
  buffer: Buffer;
  filename: string;
  generatedAt: Date;
  sizeBytes: number;
}

export function prepareReceiptTemplateData(receipt: {
  receiptNumber: string;
  status: ReceiptTemplateStatus;
  issuedAt: Date | null;
  businessSnapshot: {
    name: string;
    address: string | null;
    city: string | null;
    postalCode: string | null;
    country: string | null;
    phone: string | null;
    email: string | null;
    vatNumber: string | null;
    logoPath?: string | null;
    legalText?: string | null;
  };
  customerSnapshot: {
    name: string;
    email: string | null;
    phone: string | null;
    vatNumber: string | null;
    address: string | null;
    city: string | null;
    postalCode: string | null;
    country: string | null;
  } | null;
  itemsSnapshot: Array<{
    name: string;
    quantity: number;
    price: number;
    /** Server-computed paid-split factor; absent/invalid = undiscounted. */
    discountFactor?: number;
    taxRateId?: number;
    taxRateName?: string;
    taxRatePercent?: number;
  }>;
  subtotal: number;
  tax: number;
  taxBreakdown: ReceiptTemplateTaxBreakdown[] | null;
  discount: number;
  discountReason: string | null;
  tip: number;
  total: number;
  paymentMethod: string;
  notes: string | null;
}, locale: string = 'en', currency: string = 'EUR'): ReceiptTemplateData {
  // Issue 12: allocate the rounding residual onto the largest line so the
  // printed line totals sum exactly to the stored (paid) subtotal
  const storedSubtotal = Number(receipt.subtotal);
  const rawTotals = receipt.itemsSnapshot.map(item => {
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

  const items: ReceiptTemplateItem[] = receipt.itemsSnapshot.map((item, idx) => {
    return {
      name: item.name,
      quantity: item.quantity,
      price: Number(item.price),
      total: allocatedTotals[idx],
      taxRateId: item.taxRateId,
      taxRateName: item.taxRateName,
      taxRatePercent: item.taxRatePercent,
    };
  });

  // Heal legacy rows: pre-DbNull immediate receipts stored an empty snapshot
  // {} — no name means no customer box on the document.
  const customer = receipt.customerSnapshot && (receipt.customerSnapshot as { name?: string }).name
    ? {
        name: receipt.customerSnapshot.name,
        email: receipt.customerSnapshot.email,
        phone: receipt.customerSnapshot.phone,
        vatNumber: receipt.customerSnapshot.vatNumber,
        address: receipt.customerSnapshot.address,
        city: receipt.customerSnapshot.city,
        postalCode: receipt.customerSnapshot.postalCode,
        country: receipt.customerSnapshot.country,
      }
    : null;

  return {
    receipt: {
      receiptNumber: receipt.receiptNumber,
      status: receipt.status,
      issuedAt: receipt.issuedAt || new Date(),
business: {
      name: receipt.businessSnapshot.name,
      address: receipt.businessSnapshot.address,
      city: receipt.businessSnapshot.city,
      postalCode: receipt.businessSnapshot.postalCode,
      country: receipt.businessSnapshot.country,
      phone: receipt.businessSnapshot.phone,
      email: receipt.businessSnapshot.email,
      vatNumber: receipt.businessSnapshot.vatNumber,
      logoPath: receipt.businessSnapshot.logoPath,
      legalText: receipt.businessSnapshot.legalText,
    },
      customer,
      items,
      subtotal: Number(receipt.subtotal),
      tax: Number(receipt.tax),
      taxBreakdown: receipt.taxBreakdown,
      discount: Number(receipt.discount),
      discountReason: receipt.discountReason,
      tip: Number(receipt.tip),
      total: Number(receipt.total),
      paymentMethod: receipt.paymentMethod,
      notes: receipt.notes,
      // Root-level so the shared footer partial's {{legalText}} resolves
      // (mirrors the invoice path)
      legalText: receipt.businessSnapshot.legalText,
    },
    locale,
    currency,
  };
}
