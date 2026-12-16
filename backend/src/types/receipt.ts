import {
  ReceiptStatus,
  EmailStatus,
  TaxBreakdownItem,
} from '../shared-types';
import { unwrapJsonColumn } from '../utils/jsonParser';

// Re-export shared types for use by other backend modules
export type {
  ReceiptStatus,
  EmailStatus,
  TaxBreakdownItem,
};

/**
 * Backend BusinessSnapshot
 * Backend makes name required (string instead of string | null)
 */
export interface BusinessSnapshot {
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

/**
 * Backend CustomerSnapshot
 * Backend includes id, phone, postalCode, country fields
 */
export interface CustomerSnapshot {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  vatNumber: string | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
}

/**
 * Backend ReceiptItemSnapshot
 * Backend uses id as number, includes taxRateId, taxRateName, taxRatePercent
 * instead of effectiveTaxRate
 */
export interface ReceiptItemSnapshot {
  id: number;
  variantId: number;
  productId: number;
  name: string;
  price: number;
  quantity: number;
  taxRateId?: number;
  taxRateName?: string;
  taxRatePercent?: number;
  /** Server-computed paid-split factor (see transactions.ts / calculateTaxBreakdown); legacy lines omit it. */
  discountFactor?: number;
}

/**
 * Backend Receipt - extended with generation tracking fields
 */
export interface Receipt {
  id: number;
  receiptNumber: string;
  transactionId: number;
  customerId: number | null;
  status: ReceiptStatus;
  businessSnapshot: BusinessSnapshot;
  customerSnapshot: CustomerSnapshot | null;
  subtotal: number;
  tax: number;
  taxBreakdown: TaxBreakdownItem[] | null;
  discount: number;
  discountReason: string | null;
  tip: number;
  total: number;
  paymentMethod: string;
  itemsSnapshot: ReceiptItemSnapshot[];
  notes: string | null;
  internalNotes: string | null;
  pdfPath: string | null;
  pdfGeneratedAt: Date | null;
  issuedAt: Date | null;
  issuedBy: number;
  emailedAt: Date | null;
  emailRecipient: string | null;
  emailStatus: EmailStatus | null;
  emailErrorMessage: string | null;
  emailAttempts: number;
  voidedAt: Date | null;
  voidReason: string | null;
  voidedBy: number | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

/**
 * CreateReceiptInput - matches shared CreateReceiptInput
 */
export interface CreateReceiptInput {
  transactionId: number;
  customerId?: number | null;
  notes?: string | null;
  internalNotes?: string | null;
}

/**
 * UpdateReceiptInput - matches shared UpdateReceiptInput
 */
export interface UpdateReceiptInput {
  customerId?: number | null;
  notes?: string | null;
  internalNotes?: string | null;
}

/**
 * IssueReceiptInput - matches shared IssueReceiptInput (simplified for backend)
 */
export interface IssueReceiptInput {
  customerId?: number | null;
  notes?: string | null;
}

/**
 * VoidReceiptInput - matches shared VoidReceiptInput
 */
export interface VoidReceiptInput {
  reason: string;
}

/**
 * ReceiptFilters - backend-specific
 */
export interface ReceiptFilters {
  search?: string;
  receiptNumber?: string;
  transactionId?: number;
  customerId?: number;
  status?: ReceiptStatus | ReceiptStatus[];
  issuedAtFrom?: Date;
  issuedAtTo?: Date;
  createdAtFrom?: Date;
  createdAtTo?: Date;
  emailStatus?: EmailStatus;
  generationStatus?: string | string[];
}

/**
 * ReceiptPagination
 */
export interface ReceiptPagination {
  page: number;
  limit: number;
  sortBy?: 'receiptNumber' | 'createdAt' | 'issuedAt' | 'total' | 'status';
  sortOrder?: 'asc' | 'desc';
}

/**
 * ReceiptListResult
 */
export interface ReceiptListResult {
  receipts: ReceiptResponseDTO[];
  pagination: {
    page: number;
    limit: number;
    totalCount: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
}

/**
 * ReceiptResponseDTO - includes additional backend-only fields
 */
export interface ReceiptResponseDTO {
  id: number;
  receiptNumber: string;
  transactionId: number;
  customerId: number | null;
  status: ReceiptStatus;
  businessSnapshot: BusinessSnapshot;
  customerSnapshot: CustomerSnapshot | null;
  subtotal: number;
  tax: number;
  taxBreakdown: TaxBreakdownItem[] | null;
  discount: number;
  discountReason: string | null;
  tip: number;
  total: number;
  paymentMethod: string;
  itemsSnapshot: ReceiptItemSnapshot[];
  notes: string | null;
  internalNotes: string | null;
  pdfPath: string | null;
  pdfGeneratedAt: Date | null;
  issuedAt: Date | null;
  issuedBy: number;
  emailedAt: Date | null;
  emailRecipient: string | null;
  emailStatus: EmailStatus | null;
  emailAttempts: number;
  voidedAt: Date | null;
  voidReason: string | null;
  voidedBy: number | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  generationStatus: string;
  generationError: string | null;
  generationAttempts: number;
  lastGenerationAttempt: Date | null;
}

export function toReceiptDTO(receipt: any): ReceiptResponseDTO {
  return {
    id: receipt.id,
    receiptNumber: receipt.receiptNumber,
    transactionId: receipt.transactionId,
    customerId: receipt.customerId,
    status: receipt.status,
    // Snapshots can be legacy double-encoded strings; always answer parsed.
    businessSnapshot: unwrapJsonColumn(receipt.businessSnapshot),
    customerSnapshot: unwrapJsonColumn(receipt.customerSnapshot),
    subtotal: Number(receipt.subtotal),
    tax: Number(receipt.tax),
    taxBreakdown: unwrapJsonColumn(receipt.taxBreakdown),
    discount: Number(receipt.discount),
    discountReason: receipt.discountReason,
    tip: Number(receipt.tip),
    total: Number(receipt.total),
    paymentMethod: receipt.paymentMethod,
    itemsSnapshot: unwrapJsonColumn(receipt.itemsSnapshot),
    notes: receipt.notes,
    internalNotes: receipt.internalNotes,
    pdfPath: receipt.pdfPath,
    pdfGeneratedAt: receipt.pdfGeneratedAt,
    issuedAt: receipt.issuedAt,
    issuedBy: receipt.issuedBy,
    emailedAt: receipt.emailedAt,
    emailRecipient: receipt.emailRecipient,
    emailStatus: receipt.emailStatus,
    emailAttempts: receipt.emailAttempts,
    voidedAt: receipt.voidedAt,
    voidReason: receipt.voidReason,
    voidedBy: receipt.voidedBy,
    createdAt: receipt.createdAt,
    updatedAt: receipt.updatedAt,
    version: receipt.version,
    generationStatus: receipt.generationStatus,
    generationError: receipt.generationError,
    generationAttempts: receipt.generationAttempts,
    lastGenerationAttempt: receipt.lastGenerationAttempt,
  };
}

export function toReceiptDTOArray(receipts: any[]): ReceiptResponseDTO[] {
  return receipts.map(toReceiptDTO);
}
