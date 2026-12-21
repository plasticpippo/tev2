import { getTenantContext } from './tenantContext';
import { db } from '../db';
import { addMoney, decimalToNumber } from '../utils/money';

type TransactionClient = Parameters<Parameters<typeof db.$transaction>[0]>[0];

const VALID_PAYMENT_METHODS = ['cash', 'card', 'bank_transfer', 'other', 'split'] as const;

interface ClosingSummary {
  transactions: number;
  grossSales: number;      // Paid total (subtotal + tax + tip); discount is already baked into the stored paid split
  totalDiscounts: number;  // Sum of all discounts (informational, NOT subtracted from netSales)
  netSales: number;        // Stored transaction.total = actual paid revenue
  totalTax: number;
  totalTips: number;
  paymentMethods: { [key: string]: { count: number; total: number } };
  tills: { [key: string]: { transactions: number; total: number } };
}

// Exported for salesExport: the CSV needs the same canonical grouping as the
// closing summaries (stored casings 'Cash'/'CASH'/'cash' → one method).
export function normalizePaymentMethod(method: string | null | undefined): string {
  if (!method) return 'other';
  const normalized = method.toLowerCase();
  return VALID_PAYMENT_METHODS.includes(normalized as any) ? normalized : 'other';
}

function generateTillKey(tillId: string | number | null, tillName: string | null | undefined): string {
  const sanitizedId = String(tillId ?? 'unknown').replace(/[^a-zA-Z0-9-_]/g, '_');
  const sanitizedName = String(tillName || 'unknown').replace(/[^a-zA-Z0-9-_]/g, '_');
  return `till_${sanitizedId}_${sanitizedName}`;
}

/**
 * Calculates the summary for a daily closing based on transactions
 * that occurred between the specified start and end times.
 */
export const calculateDailyClosingSummary = async (
  startDate: Date,
  endDate: Date,
  tx?: TransactionClient
): Promise<ClosingSummary> => {
  // Get all transactions within the specified date range (excluding voided)
  const prismaClient = tx || db;
  const transactions = await prismaClient.transaction.findMany({
    where: {
      createdAt: {
        gte: startDate,
        lt: endDate
      },
      status: {
        not: 'voided'
      }
    }
  });

  // Initialize the summary object
  const summary: ClosingSummary = {
    transactions: 0,
    grossSales: 0,
    totalDiscounts: 0,
    netSales: 0,
    totalTax: 0,
    totalTips: 0,
    paymentMethods: {},
    tills: {}
  };

  // Process each transaction to build the summary
  for (const transaction of transactions) {
    // Convert Decimal to number
    const txTotal = decimalToNumber(transaction.total);
    const txSubtotal = decimalToNumber(transaction.subtotal);
    const txTax = decimalToNumber(transaction.tax);
    const txTip = decimalToNumber(transaction.tip);
    const txDiscount = decimalToNumber(transaction.discount);

    // Update basic totals
    summary.transactions++;

    // subtotal/tax are stored as the discount-scaled paid split, so
    // subtotal + tax + tip equals the stored total (paid net). A true
    // pre-discount gross isn't reconstructable from transaction-level
    // fields — grossSales therefore reports the paid amount.
    const grossAmount = addMoney(addMoney(txSubtotal, txTax), txTip);

    // Track gross sales (total before discount)
    summary.grossSales = addMoney(summary.grossSales, grossAmount);

    // Track discounts
    summary.totalDiscounts = addMoney(summary.totalDiscounts, txDiscount || 0);

    summary.totalTax = addMoney(summary.totalTax, txTax);
    summary.totalTips = addMoney(summary.totalTips, txTip);

    // Net sales = stored total (discount already reflected in the paid split)
    summary.netSales = addMoney(summary.netSales, txTotal);

    // Update payment method stats - use actual total (0 for complimentary)
    const normalizedPaymentMethod = normalizePaymentMethod(transaction.paymentMethod);
    if (!summary.paymentMethods[normalizedPaymentMethod]) {
      summary.paymentMethods[normalizedPaymentMethod] = {
        count: 0,
        total: 0
      };
    }
    summary.paymentMethods[normalizedPaymentMethod].count++;
    summary.paymentMethods[normalizedPaymentMethod].total = addMoney(
      summary.paymentMethods[normalizedPaymentMethod].total,
      txTotal // Always use actual total (0 for complimentary)
    );

    // Update till stats - use actual total (0 for complimentary)
    const tillKey = generateTillKey(transaction.tillId, transaction.tillName);
    if (!summary.tills[tillKey]) {
      summary.tills[tillKey] = {
        transactions: 0,
        total: 0
      };
    }
    summary.tills[tillKey].transactions++;
    summary.tills[tillKey].total = addMoney(summary.tills[tillKey].total, txTotal);
  }

  return summary;
};

/**
 * Creates a daily closing record with the calculated summary
 */
export const createDailyClosing = async (
  closedAt: Date,
  userId: number,
  startDate?: Date,
  tx?: TransactionClient
): Promise<number> => {
  const prismaClient = tx || db;

  // If startDate is not provided, use the beginning of the day
  const summaryStartDate = startDate || new Date(closedAt);
  if (!startDate) {
    summaryStartDate.setHours(0, 0, 0, 0);
  }

  // Calculate the summary for transactions since the start date
  const summary = await calculateDailyClosingSummary(summaryStartDate, closedAt, tx);

  // Create the daily closing record
  const dailyClosing = await prismaClient.dailyClosing.create({
    data: {
      tenantId: getTenantContext(),
      closedAt,
      summary: summary as any,
      userId
    }
  });

  return dailyClosing.id;
};
