import { db } from '../db';
import { getBusinessDayRange, BusinessDayConfig } from '../utils/businessDay';
import { decimalToNumber } from '../utils/money';
import { businessDayKeyOf, SettingsConfig } from './analyticsService';
import { normalizePaymentMethod } from './dailyClosingService';

// ---------------------------------------------------------------------------
// Raw sales ledger export (accountant CSV): transaction-level rows, voids
// INCLUDED on purpose (accountants need voids — status column says which).
// Same business-day window semantics as every other analytics service.
// ponytail: whole CSV built in memory behind the 50k row cap; stream via a
// Cursor-based findMany if a tenant ever hits the cap.
// ---------------------------------------------------------------------------
export const MAX_EXPORT_ROWS = 50_000;

export interface RawSalesRow {
  date: string;
  receiptNumber: string;
  status: string;
  paymentMethod: string;
  subtotal: number;
  tax: number;
  tip: number;
  total: number;
  staffName: string;
  tillId: string;
  tillName: string;
  customerName: string;
  voidReason: string;
}

const exportWindow = (from: string, to: string, settings?: SettingsConfig) => {
  const config: BusinessDayConfig = settings ?? { autoStartTime: '00:00' };
  const start = getBusinessDayRange(new Date(`${from}T00:00:00`), config).start;
  const end = getBusinessDayRange(new Date(`${to}T00:00:00`), config).end;
  // No status filter: completed AND voided both exported.
  return { config, where: { createdAt: { gte: start, lte: end } } };
};

export const countRawSales = async (from: string, to: string, settings?: SettingsConfig): Promise<number> => {
  const { where } = exportWindow(from, to, settings);
  return db.transaction.count({ where });
};

export const getRawSalesRows = async (from: string, to: string, settings?: SettingsConfig): Promise<RawSalesRow[]> => {
  const { config, where } = exportWindow(from, to, settings);
  const rows = await db.transaction.findMany({
    where,
    select: {
      createdAt: true,
      status: true,
      paymentMethod: true,
      subtotal: true,
      tax: true,
      tip: true,
      total: true,
      userName: true,
      tillId: true,
      tillName: true,
      voidReason: true,
      // Receipt is 1:1 (transactionId unique); may be absent (e.g. voided
      // before issue) → receiptNumber/customer stay empty cells.
      receipts: { select: { receiptNumber: true, customerSnapshot: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((row) => ({
    date: businessDayKeyOf(new Date(row.createdAt), config),
    receiptNumber: row.receipts?.[0]?.receiptNumber ?? '',
    status: row.status,
    paymentMethod: row.paymentMethod,
    subtotal: decimalToNumber(row.subtotal),
    tax: decimalToNumber(row.tax),
    tip: decimalToNumber(row.tip),
    total: decimalToNumber(row.total),
    staffName: row.userName,
    // tills have no publicId — stringified Int, same as till-sales (analytics contract)
    tillId: String(row.tillId),
    tillName: row.tillName,
    customerName: (row.receipts?.[0]?.customerSnapshot as { name?: string } | null)?.name ?? '',
    voidReason: row.voidReason ?? '',
  }));
};

const CSV_HEADERS: Record<string, string[]> = {
  en: ['Date', 'Receipt No.', 'Status', 'Payment Method', 'Subtotal', 'Tax', 'Tip', 'Total', 'Staff', 'Till ID', 'Till', 'Customer', 'Void Reason'],
  it: ['Data (giornata lavorativa)', 'N. Ricevuta', 'Stato', 'Metodo di Pagamento', 'Subtotale', 'IVA', 'Mancia', 'Totale', 'Operatore', 'ID Cassa', 'Cassa', 'Cliente', 'Motivo Annullamento'],
};

// bug 023: the CSV carries display values, not raw stored casing — one pivot
// group per method ('CASH'/'cash' → 'Cash', like the UI), Italian status
// labels, and an em dash for till-less legacy rows (tillId 0 → blank 'Cassa').
const STATUS_LABELS: Record<string, string> = { completed: 'completata', voided: 'annullata' };
const displayPaymentMethod = (method: string): string => {
  const normalized = normalizePaymentMethod(method);
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
};

// Italian-Excel money: comma decimal separator. Money columns are numeric by
// construction and exempt from the injection guard (a negative total is data).
const money = (v: number): string => v.toFixed(2).replace('.', ',');

// CSV-injection guard: formula-triggering first chars get a leading apostrophe.
const guard = (v: string): string => (/^[=+@-]/.test(v.trim()) ? `'${v}` : v);

const escape = (v: string): string => (/[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export const buildSalesCsv = (rows: RawSalesRow[], lang: string = 'en'): string => {
  const headers = CSV_HEADERS[lang] ?? CSV_HEADERS.en;
  const cellsOf = (r: RawSalesRow): string[] => [
    r.date,
    r.receiptNumber,
    STATUS_LABELS[r.status] ?? r.status,
    displayPaymentMethod(r.paymentMethod),
    money(r.subtotal),
    money(r.tax),
    money(r.tip),
    money(r.total),
    r.staffName,
    r.tillId,
    r.tillName || '—',
    r.customerName,
    r.voidReason,
  ];
  // Columns 4..7 (Subtotal..Total) are money: escape only, no guard.
  const line = (r: RawSalesRow) =>
    cellsOf(r).map((cell, i) => escape(i >= 4 && i <= 7 ? cell : guard(cell))).join(';');
  // BOM first (Excel-IT UTF-8 detection), CRLF line endings.
  return '\ufeff' + [headers.join(';'), ...rows.map(line)].join('\r\n');
};
