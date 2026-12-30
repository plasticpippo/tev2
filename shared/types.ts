// ============================================================================
// Shared types — single source of truth for both backend and frontend.
//
// This file is the canonical shared type definitions for the AssoPOS monorepo.
// The backend imports it via a relative path (../../shared/types); the frontend
// imports it via the @shared alias (see frontend/tsconfig.json + vite.config.ts).
// Do not duplicate these types elsewhere — edit them here only.
// ============================================================================

// ---------------------------------------------------------------------------
// Transaction consumption / inventory audit (frontend-facing)
// ---------------------------------------------------------------------------

export interface TransactionConsumption {
  transactionId: number;
  status: string;
  consumed: Array<{
    stockItemId: string;
    stockItemName: string;
    quantity: number;
    variantName: string;
    productName: string;
    estimated: boolean;
  }>;
  totalConsumed: number;
  expected: Array<{
    stockItemId: string;
    stockItemName: string;
    quantity: number;
  }>;
  itemFlags: Array<{
    productName: string;
    variantName: string;
    hasRecipe: boolean;
    deducted: boolean;
  }>;
  verdict: 'ok' | 'none_no_recipe' | 'review';
  issues: string[];
}

export interface InventoryAuditIssue {
  transactionId: number;
  createdAt: string;
  status: string;
  userName: string;
  issues: string[];
}

export interface InventoryAuditResult {
  totalScanned: number;
  flagged: InventoryAuditIssue[];
}

// ---------------------------------------------------------------------------
// Core domain types
// ---------------------------------------------------------------------------

export interface OrderItem {
  id: string;
  variantId: number;
  productId: number;
  name: string;
  price: number;
  quantity: number;
  effectiveTaxRate: number;
  taxRateId?: number | null;
  taxRateName: string;
  taxRatePercent: number;
}

export type ThemeColor = 'slate' | 'gray' | 'zinc' | 'neutral' | 'stone' | 'red' | 'orange' | 'amber' | 'yellow' | 'lime' | 'green' | 'emerald' | 'teal' | 'cyan' | 'sky' | 'blue' | 'indigo' | 'violet' | 'purple' | 'fuchsia' | 'pink' | 'rose' | 'warmGray' | 'coolGray';

export interface ProductVariant {
  id: number;
  productId: number;
  name: string;
  price: number;
  isFavourite?: boolean;
  stockConsumption: {
    stockItemId: string;
    quantity: number;
  }[];
  themeColor: ThemeColor;
  taxRateId?: number | null;
  /** Resolved tax rate, included by the products endpoints */
  taxRate?: TaxRate | null;
}

export interface Product {
  id: number;
  name: string;
  categoryId: number;
  variants: ProductVariant[];
}

export interface Category {
  id: number;
  name: string;
  visibleTillIds: number[] | null;
  sortOrder: number;
}

export interface User {
  /** Public UUID (publicId) — the only user identifier exposed on the wire. */
  id: string;
  name: string;
  username: string;
  role: 'Admin' | 'Cashier';
}

export interface TransactionReceiptInfo {
  id: number;
  receiptNumber: string;
  /** Number as returned by the payment response (field name differs from the list DTO) */
  number?: string;
  status: string;
  issuedAt: string | null;
  pdfUrl?: string;
}

export interface TransactionInvoiceInfo {
  id: number;
  invoiceNumber: string;
  status: string;
  issuedAt: string | null;
}

/** Receipt/invoice info as returned in the process-payment response */
export interface TransactionDocumentInfo {
  id: number;
  /** Number as returned by the payment response; absent for draft/queued documents */
  number?: string;
  status: string;
  pdfUrl?: string;
}

/** Document to issue when confirming a payment */
export type PaymentDocumentChoice = 'none' | 'receipt' | 'invoice';

// ---------------------------------------------------------------------------
// Invoices (fatture)
// ---------------------------------------------------------------------------

export type InvoiceStatus = 'draft' | 'issuing' | 'issued' | 'voided';

export interface Invoice {
  id: number;
  invoiceNumber: string;
  transactionId: number;
  customerId: number | null;
  status: InvoiceStatus;
  businessSnapshot: Record<string, unknown>;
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
  dueDate: string | null;
  pdfPath: string | null;
  pdfGeneratedAt: string | null;
  issuedAt: string | null;
  issuedBy: number;
  voidedAt: string | null;
  voidReason: string | null;
  voidedBy: number | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  generationStatus: string;
  generationError: string | null;
  generationAttempts: number;
  lastGenerationAttempt: string | null;
}

export interface CreateInvoiceInput {
  transactionId: number;
  customerId?: number | null;
  dueDate?: string | null;
  notes?: string | null;
  internalNotes?: string | null;
}

export interface UpdateInvoiceInput {
  customerId?: number | null;
  dueDate?: string | null;
  notes?: string | null;
  internalNotes?: string | null;
}

export interface IssueInvoiceInput {
  customerId?: number | null;
  dueDate?: string | null;
  notes?: string | null;
}

export interface VoidInvoiceInput {
  reason: string;
}

export interface InvoiceListFilters {
  invoiceNumber?: string;
  transactionId?: number;
  customerId?: number;
  status?: string;
  generationStatus?: string;
  issuedAtFrom?: string;
  issuedAtTo?: string;
  createdAtFrom?: string;
  createdAtTo?: string;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface Transaction {
  id: number;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  tip: number;
  discount: number;
  discountReason?: string;
  status?: 'completed' | 'complimentary' | 'voided';
  total: number;
  paymentMethod: string;
  userId: number;
  userName: string;
  tillId: number;
  tillName: string;
  createdAt: string;
  receipt?: TransactionReceiptInfo | null;
  invoice?: TransactionInvoiceInfo | null;
  voidedAt?: string | null;
  voidReason?: string | null;
  voidedBy?: number | null;
}

// ---------------------------------------------------------------------------
// Tax
// ---------------------------------------------------------------------------

export interface TaxSettings {
  mode: 'inclusive' | 'exclusive' | 'none';
  defaultTaxRateId?: number | null;
  defaultTaxRate?: TaxRate | null;
}

export interface TaxRate {
  id: number;
  name: string;
  rate: number;
  ratePercent: string;
  description: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaxRateInput {
  name: string;
  rate: number;
  description?: string | null;
  isDefault?: boolean;
}

export interface UpdateTaxRateInput {
  name?: string;
  rate?: number;
  description?: string | null;
  isDefault?: boolean;
  isActive?: boolean;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface BusinessSettings {
  name: string | null;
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

export interface Settings {
  tax: TaxSettings;
  businessDay: {
    autoStartTime: string;
    businessDayEndHour: string;
    lastManualClose: string | null;
    autoCloseEnabled: boolean;
  };
  business?: BusinessSettings;
  receipt?: {
    prefix: string;
    numberLength: number;
    startNumber: number;
    sequenceYear: boolean;
    currentYear: number | null;
    currentNumber: number;
  };
  email?: {
    smtpHost: string | null;
    smtpPort: number;
    smtpUser: string | null;
    smtpPassword: string | null;
    fromAddress: string | null;
    fromName: string | null;
    smtpSecure: boolean;
    enabled: boolean;
    autoEmailReceipts: boolean;
  };
  receiptFromPaymentModal?: {
    allowReceiptFromPaymentModal: boolean;
    receiptIssueDefaultSelected: boolean;
    receiptIssueMode: 'immediate' | 'draft';
  };
  features?: {
    tabs: boolean;
    tables: boolean;
    invoices: boolean;
    customers: boolean;
    inventory: boolean;
  };
  login?: {
    staffLoginMode: 'PASSWORD' | 'PIN' | 'USER_LIST' | 'USER_LIST_PIN';
    ownerTokenDays: number;
  };
  passwordPolicy?: {
    passwordMinLength: number;
    passwordRequireDigit: boolean;
    passwordRequireUppercase: boolean;
    passwordRequireSymbol: boolean;
  };
}

// ---------------------------------------------------------------------------
// Till / stock / inventory
// ---------------------------------------------------------------------------

export interface Till {
  id: number;
  name: string;
}

export interface PurchasingUnit {
  id: string;
  name: string;
  multiplier: number;
}

export interface StockItem {
  id: string;
  name: string;
  quantity: number;
  type: 'Ingredient' | 'Sellable Good';
  baseUnit: string;
  purchasingUnits: PurchasingUnit[];
}

export interface StockAdjustment {
  id: number;
  stockItemId: string;
  itemName: string;
  quantity: number;
  reason: string;
  userId: number;
  userName: string;
  createdAt: string;
}

export interface OrderActivityLog {
  id: number;
  action: 'Item Removed' | 'Order Cleared';
  details: string | OrderItem[];
  /** Not currently sent by the API — reserved for transaction-linked logs */
  transactionId?: number | null;
  userId: number;
  userName: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Rooms / tables / tabs / checks
// ---------------------------------------------------------------------------

export interface Room {
  id: string;
  name: string;
  description?: string;
  /** Floor-plan image (relative /uploads path) rendered behind the tables */
  backgroundImage?: string | null;
  createdAt: string;
  updatedAt: string;
  tables: Table[];
}

export interface DailyClosing {
  id: number;
  createdAt: string;
  closedAt: string;
  summary: {
    transactions: number;
    totalSales?: number;
    netSales?: number;
    grossSales?: number;
    totalDiscounts?: number;
    totalTax: number;
    totalTips: number;
    paymentMethods: Record<string, { count: number; total: number }>;
    tills: Record<string, { transactions: number; total: number }>;
  };
  userId: number;
  userName: string;
}

export type TableStatus = 'available' | 'occupied' | 'bill_requested' | 'reserved' | 'unavailable';

// Per-check lifecycle. A check is "open" until the bill is requested or it is
// paid/closed. Table status is aggregated from its checks (see TableCheck).
export type TableCheckStatus = 'open' | 'bill_requested' | 'paid';

// One partial payment against a table order (split payment). Amount covers
// exactly the summed value of `items` (whole items; empty for amount-only).
export interface TableCheckPayment {
  id: string; // uuid, client-generated ok
  amount: number; // money in EUR, 2dp
  method: string; // 'cash' | 'card' | existing Transaction paymentMethod values
  items: OrderItem[]; // items covered by this payment (may be [] for amount-only)
  createdAt: string; // ISO
  transactionId?: number; // link to the fiscal Transaction created
}

export interface TableCheck {
  id: string;
  name: string;
  items: OrderItem[];
  status: TableCheckStatus;
  tableId: string;
  tillId?: number | null;
  tillName?: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  payments?: TableCheckPayment[] | null;
}

export interface Table {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  status: TableStatus;
  roomId: string;
  capacity?: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  room: Room;
  // Optional: the tables API never includes checks (they come per-tab); this
  // used to force every consumer to fabricate an empty array.
  checks?: TableCheck[];
}

export interface Tab {
  id: number;
  name: string;
  items: OrderItem[];
  createdAt: string;
  tillId: number;
  tillName: string;
  version: number;
}

// ---------------------------------------------------------------------------
// Consumption reports
// ---------------------------------------------------------------------------

export interface ConsumptionReportItem {
  id: string;
  productId: number;
  productName: string;
  variantId: number;
  variantName: string;
  categoryId: number;
  categoryName: string;
  stockItemId: string;
  stockItemName: string;
  stockItemType: string;
  quantityConsumed: number;
}

export interface ConsumptionReportTotal {
  stockItemId: string;
  stockItemName: string;
  stockItemType: string;
  totalQuantity: number;
}

export interface ConsumptionReportResponse {
  details: ConsumptionReportItem[];
  totals: ConsumptionReportTotal[];
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

export type ReceiptStatus = 'draft' | 'issued' | 'voided' | 'emailed';
export type EmailStatus = 'pending' | 'sent' | 'failed' | 'bounced';

export interface Customer {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
  vatNumber: string | null;
  notes: string | null;
  isActive: boolean;
  createdBy: {
    id: number;
    name: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface CreateCustomerInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  postalCode?: string | null;
  country?: string | null;
  vatNumber?: string | null;
  notes?: string | null;
}

export interface UpdateCustomerInput extends CreateCustomerInput {
  id: number;
  isActive?: boolean;
}

export interface TaxBreakdownItem {
  rateName: string;
  ratePercent: number;
  taxableAmount: number;
  taxAmount: number;
}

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
}

export interface BusinessSnapshot {
  name: string | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
  vatNumber: string | null;
  email: string | null;
  phone: string | null;
  logoPath: string | null;
}

export interface CustomerSnapshot {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
  vatNumber: string | null;
}

/**
 * Receipt as returned by the API (flat DTO — mirrors backend ReceiptResponseDTO).
 * Money fields are top-level; the customer is referenced by customerId/customerSnapshot.
 */
export interface Receipt {
  id: number;
  receiptNumber: string;
  transactionId: number;
  customerId: number | null;
  status: ReceiptStatus;
  businessSnapshot: BusinessSnapshot | null;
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
  pdfGeneratedAt: string | null;
  issuedAt: string | null;
  issuedBy: number;
  emailedAt: string | null;
  emailRecipient: string | null;
  emailStatus: EmailStatus | null;
  emailAttempts: number;
  voidedAt: string | null;
  voidReason: string | null;
  voidedBy: number | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  generationStatus: string;
  generationError: string | null;
  generationAttempts: number;
  lastGenerationAttempt: string | null;
}

export interface CreateReceiptInput {
  transactionId: number;
  customerId?: number | null;
  notes?: string | null;
  internalNotes?: string | null;
}

export interface UpdateReceiptInput {
  customerId?: number | null;
  notes?: string | null;
  internalNotes?: string | null;
}

export interface IssueReceiptInput {
  customerId?: number | null;
  notes?: string | null;
  internalNotes?: string | null;
  /** Sent by the payment modal; currently informational (backend issues PDF by default) */
  generatePdf?: boolean;
}

export interface VoidReceiptInput {
  reason: string;
  internalNotes?: string;
}

export interface SendReceiptEmailInput {
  email?: string;
}

export interface ReceiptListFilters {
  page?: number;
  /** Page size — the service maps this to the API's `limit` param */
  pageSize?: number;
  limit?: number;
  search?: string;
  status?: ReceiptStatus;
  emailStatus?: EmailStatus;
  customerId?: number;
  transactionId?: number;
  receiptNumber?: string;
  generationStatus?: string;
  /** Mapped by the service to the API's `issuedAtFrom` param */
  startDate?: string;
  /** Mapped by the service to the API's `issuedAtTo` param */
  endDate?: string;
  issuedAtFrom?: string;
  issuedAtTo?: string;
  createdAtFrom?: string;
  createdAtTo?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
    hasNextPage?: boolean;
    hasPrevPage?: boolean;
  };
}

export interface CustomerListFilters {
  page?: number;
  limit?: number;
  /** Used by the customers list endpoint (sent as pageSize) */
  pageSize?: number;
  search?: string;
  isActive?: boolean;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}
