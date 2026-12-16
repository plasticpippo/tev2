import { TaxBreakdownItem } from './receipt';
import { InvoiceStatus, Prisma } from '@prisma/client';
import { unwrapJsonColumn } from '../utils/jsonParser';

export type { TaxBreakdownItem };
export { InvoiceStatus };

export type InvoiceCustomerSnapshot = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  vatNumber: string | null;
  fiscalCode: string | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
};

export type InvoiceItemSnapshot = {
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
};

export interface CreateInvoiceInput {
  customerId?: number | null;
  dueDate?: Date | null;
  notes?: string | null;
  internalNotes?: string | null;
}

export interface UpdateInvoiceInput {
  customerId?: number | null;
  dueDate?: Date | null;
  notes?: string | null;
  internalNotes?: string | null;
}

export interface IssueInvoiceInput {
  customerId?: number | null;
  dueDate?: Date | null;
  notes?: string | null;
}

export interface VoidInvoiceInput {
  reason: string;
}

export interface InvoiceFilters {
  search?: string;
  invoiceNumber?: string;
  transactionId?: number;
  customerId?: number;
  status?: InvoiceStatus | InvoiceStatus[];
  issuedAtFrom?: Date;
  issuedAtTo?: Date;
  createdAtFrom?: Date;
  createdAtTo?: Date;
  generationStatus?: string | string[];
}

export interface InvoicePagination {
  page: number;
  limit: number;
  sortBy?: 'invoiceNumber' | 'createdAt' | 'issuedAt' | 'total' | 'status';
  sortOrder?: 'asc' | 'desc';
}

export interface InvoiceListResult {
  invoices: InvoiceResponseDTO[];
  pagination: {
    page: number;
    limit: number;
    totalCount: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
}

export interface InvoiceResponseDTO {
  id: number;
  invoiceNumber: string;
  transactionId: number;
  customerId: number | null;
  status: InvoiceStatus;
  businessSnapshot: Record<string, unknown>;
  customerSnapshot: InvoiceCustomerSnapshot | null;
  subtotal: number;
  tax: number;
  taxBreakdown: TaxBreakdownItem[] | null;
  discount: number;
  discountReason: string | null;
  tip: number;
  total: number;
  paymentMethod: string;
  itemsSnapshot: InvoiceItemSnapshot[];
  notes: string | null;
  internalNotes: string | null;
  dueDate: Date | null;
  pdfPath: string | null;
  pdfGeneratedAt: Date | null;
  issuedAt: Date | null;
  issuedBy: number;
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

type InvoiceRow = Prisma.InvoiceGetPayload<{}>;

export function toInvoiceDTO(invoice: InvoiceRow): InvoiceResponseDTO {
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    transactionId: invoice.transactionId,
    customerId: invoice.customerId,
    status: invoice.status,
    // Snapshots can be legacy double-encoded strings; always answer parsed.
    businessSnapshot: unwrapJsonColumn<Record<string, unknown>>(invoice.businessSnapshot),
    customerSnapshot: unwrapJsonColumn<InvoiceCustomerSnapshot | null>(invoice.customerSnapshot) ?? null,
    subtotal: Number(invoice.subtotal),
    tax: Number(invoice.tax),
    taxBreakdown: unwrapJsonColumn<TaxBreakdownItem[] | null>(invoice.taxBreakdown),
    discount: Number(invoice.discount),
    discountReason: invoice.discountReason,
    tip: Number(invoice.tip),
    total: Number(invoice.total),
    paymentMethod: invoice.paymentMethod,
    itemsSnapshot: unwrapJsonColumn<InvoiceItemSnapshot[]>(invoice.itemsSnapshot),
    notes: invoice.notes,
    internalNotes: invoice.internalNotes,
    dueDate: invoice.dueDate,
    pdfPath: invoice.pdfPath,
    pdfGeneratedAt: invoice.pdfGeneratedAt,
    issuedAt: invoice.issuedAt,
    issuedBy: invoice.issuedBy,
    voidedAt: invoice.voidedAt,
    voidReason: invoice.voidReason,
    voidedBy: invoice.voidedBy,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
    version: invoice.version,
    generationStatus: invoice.generationStatus,
    generationError: invoice.generationError,
    generationAttempts: invoice.generationAttempts,
    lastGenerationAttempt: invoice.lastGenerationAttempt,
  };
}

export function toInvoiceDTOArray(invoices: InvoiceRow[]): InvoiceResponseDTO[] {
  return invoices.map(toInvoiceDTO);
}
