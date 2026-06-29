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
  id: number;
  name: string;
  username: string;
  role: 'Admin' | 'Cashier';
}

export interface TransactionReceiptInfo {
  id: number;
  receiptNumber: string;
  status: string;
  issuedAt: string | null;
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
  voidedAt?: string | null;
  voidReason?: string | null;
  voidedBy?: number | null;
}

export interface TaxSettings {
  mode: 'inclusive' | 'exclusive' | 'none';
}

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
 receiptFromPaymentModal: {
 allowReceiptFromPaymentModal: boolean;
 receiptIssueDefaultSelected: boolean;
 receiptIssueMode: "immediate" | "draft";
 };
}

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
    userId: number;
    userName: string;
    createdAt: string;
}

export interface Room {
    id: string;
    name: string;
    description?: string;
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
    checks: TableCheck[];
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

export interface TaxRate {
  id: number;
  name: string;
  rate: number;  // Frontend expects number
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
