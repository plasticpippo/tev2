import { db } from '../db';
import { AnalyticsParams } from '../utils/validation';
import { getBusinessDayRange, parseTimeString, getHoursInBusinessDay, BusinessDayConfig } from '../utils/businessDay';
import { addMoney, roundMoney, divideMoney, multiplyMoney, subtractMoney, decimalToNumber, addCost, multiplyCost } from '../utils/money';
import { Transaction } from '@prisma/client';

interface ProductPerformance {
  id: number;
  name: string;
  categoryId: number;
  categoryName: string;
  totalQuantity: number;
  totalRevenue: number;
  averagePrice: number;
  transactionCount: number;
}

interface ProductPerformanceResult {
  products: ProductPerformance[];
  metadata: {
    totalCount: number;
    totalPages: number;
    currentPage: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
  summary: {
    totalRevenue: number;
    totalUnitsSold: number;
    topProduct: {
      name: string;
      revenue: number;
      quantity: number;
    } | null;
  };
}

// ---------------------------------------------------------------------------
// A3: one timezone/day basis — every date-window in this file goes through
// utils/businessDay.ts (server-local day boundaries + businessDayEndHour).
// Services take an optional SettingsConfig; callers without settings (tests,
// missing settings row) fall back to '00:00' = server-local calendar days.
// ---------------------------------------------------------------------------
export interface SettingsConfig {
  autoStartTime: string;
  businessDayEndHour?: string;
}

function businessDayConfig(settings?: SettingsConfig): BusinessDayConfig {
  return settings ?? { autoStartTime: '00:00' };
}

function localDateLabel(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/** Business-day labels for [startDate..endDate], server-local, one per day. */
function businessDayKeys(startDate: string, endDate: string): string[] {
  const keys: string[] = [];
  const end = new Date(`${endDate}T00:00:00`);
  const cursor = new Date(`${startDate}T00:00:00`);
  while (cursor <= end) {
    keys.push(localDateLabel(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
}

/** The business-day label a transaction timestamp belongs to. (Also used by
 *  the raw sales export.) */
export function businessDayKeyOf(createdAt: Date, config: BusinessDayConfig): string {
  const { hours, minutes } = parseTimeString(config.businessDayEndHour || config.autoStartTime);
  const d = new Date(createdAt);
  // Business day D runs [D@HH:MM, D+1@HH:MM): a timestamp earlier in the
  // morning than the cutoff belongs to the previous day's business day.
  if (d.getHours() * 60 + d.getMinutes() < hours * 60 + minutes) {
    d.setDate(d.getDate() - 1);
  }
  return localDateLabel(d);
}

/**
 * Aggregates product performance data based on the provided parameters
 */
export const aggregateProductPerformance = async (
  params: AnalyticsParams,
  settings?: SettingsConfig
): Promise<ProductPerformanceResult> => {
  const {
    startDate,
    endDate,
    startTime,
    endTime,
    productId,
    categoryId,
    sortBy = 'revenue',
    sortOrder = 'desc',
    page = 1,
    limit = 10,
    includeAllProducts = true,
  } = params;

  const config = businessDayConfig(settings);
  const hasStartDateTime = !!startTime && startTime.includes('T');
  const hasEndDateTime = !!endTime && endTime.includes('T');

  // Build where clause for filtering transactions (A1: filters live in the
  // Prisma where; A3: date-only windows are business-day ranges)
  const whereClause: any = {};

  const createdAt: any = {};
  if (startDate || endDate || hasStartDateTime || hasEndDateTime) {
    if (startDate) {
      createdAt.gte = hasStartDateTime
        ? new Date(startTime)
        : getBusinessDayRange(new Date(startDate), config).start;
    } else if (hasStartDateTime) {
      createdAt.gte = new Date(startTime);
    }
    if (endDate) {
      if (hasEndDateTime) {
        const endDateTime = new Date(endTime);
        endDateTime.setSeconds(59);
        endDateTime.setMilliseconds(999);
        createdAt.lte = endDateTime;
      } else {
        createdAt.lte = getBusinessDayRange(new Date(endDate), config).end;
      }
    } else if (hasEndDateTime) {
      createdAt.lte = new Date(endTime);
    }
    whereClause.createdAt = createdAt;
  }

  // Exclude voided transactions from analytics
  whereClause.status = { not: 'voided' };

  // Extract products and categories to map product IDs to names and categories
  // (A1: slim catalog projection; fetched first so the category filter can be
  // expressed as a relation filter on productId in the Prisma where clause)
  const products = await db.product.findMany({
    select: {
      id: true,
      name: true,
      categoryId: true,
      category: { select: { name: true } },
    },
  });

  const productMap = new Map<number, { name: string; categoryId: number; categoryName: string }>();
  products.forEach((product: { id: number; name: string; categoryId: number; category: { name: string } | null }) => {
    productMap.set(product.id, {
      name: product.name,
      categoryId: product.categoryId,
      categoryName: product.category?.name || 'Uncategorized',
    });
  });

  // A1: product/category filters moved into the Prisma where clause.
  // TransactionItem has no product relation, so the category filter goes
  // through the slim catalog's product ids. Both filters constrain the same
  // TransactionItem (product X must be in the category AND match productId).
  const itemFilter: any = {};
  if (productId) itemFilter.productId = productId;
  if (categoryId) {
    const categoryProductIds = products.filter(p => p.categoryId === categoryId).map(p => p.id);
    if (itemFilter.productId !== undefined) {
      itemFilter.AND = [{ productId: itemFilter.productId }, { productId: { in: categoryProductIds } }];
      delete itemFilter.productId;
    } else {
      itemFilter.productId = { in: categoryProductIds };
    }
  }
  if (Object.keys(itemFilter).length > 0) {
    whereClause.transactionItems = { some: itemFilter };
  }

  // A1: slim projections only — no full objects, no unrelated relations.
  const transactions = await db.transaction.findMany({
    where: whereClause,
    select: {
      id: true,
      discount: true,
      subtotal: true,
      items: true, // legacy Json fallback for transactions without rows
      transactionItems: {
        select: {
          productId: true,
          variantId: true,
          productName: true,
          price: true,
          quantity: true,
          effectiveTaxRate: true,
        },
      },
    },
  });

  // Group transaction items by product and calculate metrics.
  // A4: transactionCount = DISTINCT transactions, not line items.
  const productMetricsMap = new Map<number, ProductPerformance & { txIds: Set<number> }>();

  for (const transaction of transactions) {
    const items = parseTransactionItems(transaction);
    const fallbackFactor = legacyDiscountFactor(decimalToNumber(transaction.discount), items);
    // Net-of-VAT per-item revenue (A3): Σ per transaction === tx.subtotal in inclusive mode
    const netRevenues = netItemRevenues(items, fallbackFactor, decimalToNumber(transaction.subtotal));

    items.forEach((item: any, idx: number) => {
      // Skip if item doesn't have the required structure
      if (!item.productId || typeof item.quantity !== 'number' || typeof item.price !== 'number') {
        return;
      }

      const prodId = item.productId;

      // Get product info from our map
      const productInfo = productMap.get(prodId);
      if (!productInfo) {
        return; // Skip if product doesn't exist
      }

      if (!productMetricsMap.has(prodId)) {
        productMetricsMap.set(prodId, {
          id: prodId,
          name: productInfo.name,
          categoryId: productInfo.categoryId,
          categoryName: productInfo.categoryName,
          totalQuantity: 0,
          totalRevenue: 0,
          averagePrice: 0,
          transactionCount: 0,
          txIds: new Set<number>(),
        });
      }

      const productMetrics = productMetricsMap.get(prodId)!;
      productMetrics.totalQuantity += item.quantity;
      productMetrics.totalRevenue = addMoney(productMetrics.totalRevenue, netRevenues[idx]); // net of VAT = what transaction.subtotal records
      productMetrics.txIds.add(transaction.id);
    });
  }

  // Convert map to array and filter by category if specified (category filter
  // mirrors the where-clause intent for data already fetched / legacy callers)
  let productMetricsArray = Array.from(productMetricsMap.values()).map(({ txIds, ...rest }) => ({
    ...rest,
    transactionCount: txIds.size, // A4: distinct transactions
  }));

  if (categoryId) {
    productMetricsArray = productMetricsArray.filter(p => p.categoryId === categoryId);
  }

  if (productId) {
    productMetricsArray = productMetricsArray.filter(p => p.id === productId);
  }

  // Calculate average price for each product
  productMetricsArray.forEach(product => {
    if (product.totalQuantity > 0) {
      product.averagePrice = roundMoney(divideMoney(product.totalRevenue, product.totalQuantity));
    }
  });

  // Apply sorting
  productMetricsArray.sort((a, b) => {
    let comparison = 0;

    switch (sortBy) {
      case 'revenue':
        comparison = a.totalRevenue - b.totalRevenue;
        break;
      case 'quantity':
        comparison = a.totalQuantity - b.totalQuantity;
        break;
      case 'name':
        comparison = a.name.localeCompare(b.name);
        break;
    }

    // Apply sort order
    return sortOrder === 'asc' ? comparison : -comparison;
  });

  // Calculate totals for summary
  const totalRevenue = roundMoney(productMetricsArray.reduce((sum, product) => addMoney(sum, product.totalRevenue), 0));
  const totalUnitsSold = productMetricsArray.reduce((sum, product) => sum + product.totalQuantity, 0);

  // Find top product (with bounds checking)
  const topProduct = productMetricsArray.length > 0 && productMetricsArray[0]
    ? {
        name: productMetricsArray[0].name,
        revenue: productMetricsArray[0].totalRevenue,
        quantity: productMetricsArray[0].totalQuantity,
      }
    : null;

  // Apply pagination if needed
  const totalCount = productMetricsArray.length;
  const startIndex = (page - 1) * limit;
  const endIndex = startIndex + limit;

  let paginatedProducts = productMetricsArray.slice(startIndex, endIndex);

  // If includeAllProducts is false, limit to top 5 for backward compatibility
  if (!includeAllProducts) {
    paginatedProducts = productMetricsArray.slice(0, 5);
  }

  const totalPages = Math.ceil(totalCount / limit);

  return {
    products: paginatedProducts,
    metadata: {
      totalCount,
      totalPages,
      currentPage: page,
      hasNextPage: endIndex < totalCount,
      hasPrevPage: startIndex > 0,
    },
    summary: {
      totalRevenue,
      totalUnitsSold,
      topProduct,
    },
  };
};

// ============================================================================
// HOURLY SALES AGGREGATION
// ============================================================================

export interface HourlyDataPoint {
  hour: string;           // Format: "HH:00"
  total: number;
  transactionCount: number;
  averageTransaction: number;
}

export interface HourlySalesResult {
  date: string;
  businessDayStart: Date;
  businessDayEnd: Date;
  hourlyData: HourlyDataPoint[];
  summary: {
    totalSales: number;
    totalTransactions: number;
    peakHour: string;
    peakHourTotal: number;
    averageHourly: number;
  };
}

export interface ComparisonResult {
  period1: HourlySalesResult;
  period2: HourlySalesResult;
  comparison: {
    hourlyDifferences: {
      hour: string;
      difference: number;
      percentChange: number;
    }[];
    summaryDifference: {
      totalSalesDifference: number;
      totalSalesPercentChange: number;
      transactionCountDifference: number;
      transactionCountPercentChange: number;
    };
  };
}

/**
 * Safely calculates percentage change with guards against division by zero and invalid values
 */
function safePercentage(value: number, total: number): number {
  if (total === 0 || !isFinite(total) || !isFinite(value)) {
    return value > 0 ? 100 : 0;
  }
  return roundMoney((value / total) * 100);
}

/**
 * Aggregates hourly sales data for a specific business day
 */
// Wave 2: hourly aggregation over a business-day range; a single day is the
// degenerate range [date, date], so existing single-day behavior is unchanged.
export const aggregateHourlySales = async (
  date: string,  // ISO date string "YYYY-MM-DD"
  settings: SettingsConfig
): Promise<HourlySalesResult> => hourlySalesForRange(date, date, settings);

const hourlySalesForRange = async (
  startDate: string,
  endDate: string,
  settings: SettingsConfig
): Promise<HourlySalesResult> => {
  // Business-day window across [startDate..endDate]
  const config = businessDayConfig(settings);
  const start = getBusinessDayRange(new Date(startDate), config).start;
  const end = getBusinessDayRange(new Date(endDate), config).end;

  // A1: fetch transactions within the business day (excluding voided) with a
  // slim projection — no relations loaded.
  const transactions = await db.transaction.findMany({
    where: {
      createdAt: {
        gte: start,
        lte: end,
      },
      status: {
        not: 'voided',
      },
    },
    select: {
      createdAt: true,
      subtotal: true,
      tax: true,
      tip: true,
      total: true,
    },
  });

  // Get start hour and calculate hours in business day
  // A31: anchor the bucket axis to the same field that opens the business-day
  // window (getBusinessDayRange starts at businessDayEndHour, not autoStartTime)
  const { hours: startHours } = parseTimeString(config.businessDayEndHour || settings.autoStartTime);
  const hoursInDay = getHoursInBusinessDay(
    settings.autoStartTime,
    settings.businessDayEndHour
  );

  // Initialize hourly buckets
  const hourlyBuckets: Map<string, { total: number; count: number }> = new Map();
  for (let i = 0; i < hoursInDay; i++) {
    const hour = (startHours + i) % 24;
    const label = `${hour.toString().padStart(2, '0')}:00`;
    hourlyBuckets.set(label, { total: 0, count: 0 });
  }

  // Aggregate transactions into hourly buckets
  let totalSales = 0;
  let totalTransactions = 0;

  for (const transaction of transactions) {
    const transactionDate = new Date(transaction.createdAt);
    const transactionHour = transactionDate.getHours();

    // Calculate which hour bucket this belongs to
    let hoursSinceStart = transactionHour - startHours;
    if (hoursSinceStart < 0) {
      hoursSinceStart += 24; // Crosses midnight
    }

    const bucketHour = (startHours + hoursSinceStart) % 24;
    const label = `${bucketHour.toString().padStart(2, '0')}:00`;

    // A4: revenue basis is the stored total (paid split) — complimentary
    // transactions keep their stored values, no special-casing.
    const grossAmount = decimalToNumber(transaction.total);

    const bucket = hourlyBuckets.get(label);
    if (bucket) {
      bucket.total = addMoney(bucket.total, grossAmount);
      bucket.count += 1;
    }

    totalSales = addMoney(totalSales, grossAmount);
    totalTransactions += 1;
  }

  // Convert to array and calculate summary
  const hourlyData: HourlyDataPoint[] = [];
  let peakHour = '';
  let peakHourTotal = 0;

  for (const [hour, data] of hourlyBuckets) {
    hourlyData.push({
      hour,
      total: roundMoney(data.total),
      transactionCount: data.count,
      averageTransaction: data.count > 0 ? roundMoney(divideMoney(data.total, data.count)) : 0,
    });

    if (data.total > peakHourTotal) {
      peakHour = hour;
      peakHourTotal = data.total;
    }
  }

  // A4: on the current business day, divide by hours elapsed so far, not 24.
  const totalHours = hoursInDay * businessDayKeys(startDate, endDate).length;
  const nowMs = Date.now();
  const elapsedHours = (nowMs - start.getTime()) / 3600000;
  const averageHourlyDivisor =
    elapsedHours > 0 && elapsedHours < totalHours ? elapsedHours : totalHours;

  return {
    date: startDate === endDate ? startDate : `${startDate}..${endDate}`,
    businessDayStart: start,
    businessDayEnd: end,
    hourlyData,
    summary: {
      totalSales: roundMoney(totalSales),
      totalTransactions,
      peakHour,
      peakHourTotal,
      averageHourly: roundMoney(divideMoney(totalSales, averageHourlyDivisor)),
    },
  };
};

function buildHourlyComparison(period1: HourlySalesResult, period2: HourlySalesResult): ComparisonResult {
  // Calculate hourly differences
  const hourlyDifferences = period1.hourlyData.map((hour1, index) => {
    const hour2 = period2.hourlyData?.[index];
    if (!hour2) {
      return {
        hour: hour1.hour,
        difference: hour1.total,
        percentChange: hour1.total > 0 ? 100 : 0,
      };
    }
    const difference = subtractMoney(hour1.total, hour2.total);
    const percentChange = safePercentage(subtractMoney(hour1.total, hour2.total), hour2.total);

    return {
      hour: hour1.hour,
      difference: roundMoney(difference),
      percentChange,
    };
  });

  // Calculate summary differences
  const totalSalesDifference = roundMoney(subtractMoney(period1.summary.totalSales, period2.summary.totalSales));
  const totalSalesPercentChange = safePercentage(
    subtractMoney(period1.summary.totalSales, period2.summary.totalSales),
    period2.summary.totalSales
  );

  const transactionCountDifference = period1.summary.totalTransactions - period2.summary.totalTransactions;
  const transactionCountPercentChange = safePercentage(
    period1.summary.totalTransactions - period2.summary.totalTransactions,
    period2.summary.totalTransactions
  );

  return {
    period1,
    period2,
    comparison: {
      hourlyDifferences,
      summaryDifference: {
        totalSalesDifference,
        totalSalesPercentChange,
        transactionCountDifference,
        transactionCountPercentChange,
      },
    },
  };
}

/**
 * Compares hourly sales between two business days
 */
export const compareHourlySales = async (
  date1: string,
  date2: string,
  settings: SettingsConfig
): Promise<ComparisonResult> => {
  const [period1, period2] = await Promise.all([
    hourlySalesForRange(date1, date1, settings),
    hourlySalesForRange(date2, date2, settings),
  ]);
  return buildHourlyComparison(period1, period2);
};

// Wave 2: compare two full business-day ranges — same response shape as the
// single-day compare, buckets summed across each range's days.
export const compareHourlySalesRanges = async (
  startDate1: string,
  endDate1: string,
  startDate2: string,
  endDate2: string,
  settings: SettingsConfig
): Promise<ComparisonResult> => {
  const [period1, period2] = await Promise.all([
    hourlySalesForRange(startDate1, endDate1, settings),
    hourlySalesForRange(startDate2, endDate2, settings),
  ]);
  return buildHourlyComparison(period1, period2);
};

// ============================================================================
// PROFIT ANALYTICS
// ============================================================================

export interface ProfitPeriod {
  start: string;
  end: string;
}

export interface ProfitSummary {
  period: ProfitPeriod;
  revenue: number;
  cogs: number;
  grossProfit: number;
  marginPercent: number;
  transactionCount: number;
  averageTransaction: number;
  averageMargin: number;
  transactionsWithCosts: number;
  costCoveragePercent: number;
}

export interface ProfitComparison {
  current: ProfitSummary;
  previous: ProfitSummary;
  changes: {
    revenueChange: number;
    revenueChangePercent: number;
    cogsChange: number;
    cogsChangePercent: number;
    grossProfitChange: number;
    grossProfitChangePercent: number;
    marginChangePp: number;
  };
}

export interface CategoryMargin {
  categoryId: number;
  categoryName: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  marginPercent: number;
  transactionCount: number;
  itemsSold: number;
}

export interface ProductMargin {
  productId: number;
  productName: string;
  variantId: number;
  variantName: string;
  categoryId: number;
  categoryName: string;
  revenue: number;
  cogs: number | null;
  grossProfit: number | null;
  marginPercent: number | null;
  quantitySold: number;
  hasCostData: boolean;
}

export interface MarginTrendPoint {
  date: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  marginPercent: number;
  transactionCount: number;
}

export interface ProfitDashboardData {
  summary: ProfitSummary;
  comparison: ProfitComparison | null;
  byCategory: CategoryMargin[];
  byProduct: ProductMargin[];
  trend: MarginTrendPoint[];
}

/**
 * Proportional order-discount factor for legacy transactions whose items
 * carry no stored discountFactor: 1 - discount / Σ undiscounted line
 * totals, clamped at 0 (discount ≥ total = complimentary, nothing paid).
 * Same formula createTransactionCore uses. Plain float — divideMoney would
 * round the ratio to 2dp.
 */
function legacyDiscountFactor(discount: number, items: any[]): number {
  if (discount <= 0) return 1;
  const linesTotal = items.reduce((sum, it) => (
    typeof it.price === 'number' && typeof it.quantity === 'number'
      ? sum + it.price * it.quantity
      : sum
  ), 0);
  return linesTotal > 0 ? Math.max(0, 1 - discount / linesTotal) : 1;
}

function lineRevenueFactor(item: any, fallbackFactor: number): number {
  const stored = item.discountFactor;
  return typeof stored === 'number' && stored >= 0 && stored <= 1 ? stored : fallbackFactor;
}

/**
 * Item's own VAT rate as a FRACTION (0.22 = 22%), matching how handlers/
 * transactions.ts stores it on both the items Json and TransactionItem rows
 * (effectiveTaxRate). taxRatePercent (percent units) is the legacy-JSON
 * spelling. Returns null only when genuinely unavailable; an explicit 0
 * (exempt) is a legitimate value and returns 0.
 */
function itemTaxRate(item: any): number | null {
  let rate = item.effectiveTaxRate;
  if (rate === undefined && typeof item.taxRatePercent === 'number') {
    rate = item.taxRatePercent / 100;
  }
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? rate : null;
}

/**
 * A3/A4: per-item revenue NET of VAT, one entry per parsed item (0 for
 * structurally invalid lines). In inclusive tax mode stored line prices are
 * GROSS of VAT while transaction.subtotal is NET, so summing gross lines
 * overshot every revenue figure by exactly the stored tax (canonical
 * 3×€10.00 @ 22% inclusive, −€1: gross paid line 29.00 vs stored
 * subtotal 23.77), and COGS weights itemRevenue/subtotal mixed bases so
 * they summed to 1+rate and the largest-item remainder dumped a −rate
 * residual into one category (txCost 10.00 → 1.88/4.06/4.06 instead of
 * 3.33/3.33/3.34).
 *
 * Conversion mirrors splitLineTax's per-line inclusive split —
 * roundMoney(line / (1 + rate)) with the item's own rate — so when items
 * map 1:1 to the payment-path lines, Σ item revenue === transaction.subtotal
 * exactly (29.00 / 1.22 → 23.77 === stored subtotal 23.77). Exclusive/none
 * have Σ gross === subtotal already (they tie exactly) and are returned
 * unchanged: byte-identical to the old basis.
 * ponytail: an item whose rate is genuinely unavailable takes the
 * transaction-level ratio (its gross share of subtotal) instead — slightly
 * off on mixed-rate orders; storing taxAmount on TransactionItem rows
 * would make it exact.
 */
function netItemRevenues(items: any[], fallbackFactor: number, subtotal: number): number[] {
  const lines = items.map(item => {
    const valid = item.productId
      && typeof item.quantity === 'number' && typeof item.price === 'number';
    return {
      gross: valid
        ? discountedLineRevenue(item.price, item.quantity, lineRevenueFactor(item, fallbackFactor))
        : 0,
      rate: valid ? itemTaxRate(item) : null,
    };
  });
  const sumGross = lines.reduce((sum, line) => sum + line.gross, 0);
  // Inclusive detection: VAT is baked into the prices only when Σ gross
  // exceeds the stored net subtotal beyond rounding noise (exclusive/none
  // — and zero-VAT inclusive — tie exactly, so this is a no-op for them).
  if (!(subtotal > 0) || sumGross <= subtotal + 0.005) {
    return lines.map(line => line.gross);
  }
  const ratio = subtotal / sumGross;
  return lines.map(({ gross, rate }) =>
    rate !== null ? roundMoney(gross / (1 + rate)) : roundMoney(gross * ratio)
  );
}

/**
 * Discount-aware line revenue: scale the undiscounted line total by the
 * order-level discount factor so Σ product revenue ties to the till's net
 * figures on discounted sales. Round once at the end; factor === 1
 * (undiscounted) returns the plain multiplyMoney total unchanged.
 */
function discountedLineRevenue(price: number, quantity: number, factor: number): number {
  const lineTotal = multiplyMoney(price, quantity);
  return factor === 1 ? lineTotal : roundMoney(lineTotal * factor);
}

interface TxRowWithItems {
  items: unknown;
  transactionItems?: any[];
}

function parseTransactionItems(
  transaction: TxRowWithItems
): any[] {
  // Source of truth: relational TransactionItem rows; fall back to the legacy
  // items Json when a transaction has no rows (pre-backfill / legacy data).
  const rows = transaction.transactionItems;
  if (rows && rows.length > 0) {
    return rows.map((row) => ({
      productId: row.productId,
      variantId: row.variantId,
      name: row.productName,
      price: decimalToNumber(row.price),
      quantity: row.quantity,
      // Fraction (0.22 = 22%), needed for the net-of-VAT revenue basis (A3)
      effectiveTaxRate: row.effectiveTaxRate != null ? decimalToNumber(row.effectiveTaxRate) : undefined,
    }));
  }
  let items: any[] = [];
  const rawItems = (transaction as any).items;
  if (Array.isArray(rawItems)) {
    items = rawItems as any;
  } else if (typeof rawItems === 'string') {
    try {
      const parsed = JSON.parse(rawItems);
      if (Array.isArray(parsed)) {
        items = parsed;
      }
    } catch (e) {
      console.error('Error parsing transaction items:', e);
    }
  } else if (typeof rawItems === 'object' && rawItems !== null) {
    items = (rawItems as unknown) as any[];
  }
  return items;
}

// A3: business-day windows instead of UTC-midnight T00:00:00Z windows.
function computePeriodDates(
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): { start: Date; end: Date } {
  const config = businessDayConfig(settings);
  const start = getBusinessDayRange(new Date(startDate), config).start;
  const end = getBusinessDayRange(new Date(endDate), config).end;
  return { start, end };
}

function computePreviousPeriod(startDate: string, endDate: string): { prevStart: string; prevEnd: string } {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  const dayCount = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  const prevEnd = new Date(start);
  prevEnd.setDate(prevEnd.getDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setDate(prevStart.getDate() - (dayCount - 1));
  return {
    prevStart: localDateLabel(prevStart),
    prevEnd: localDateLabel(prevEnd),
  };
}

// ---------------------------------------------------------------------------
// A1: tx-level SUMs / counts come from Prisma aggregate (plain SUM/COUNT on
// stored columns); margin math stays in JS.
// ---------------------------------------------------------------------------

interface ProfitMarginStats {
  transactionsWithCosts: number;
  sumMarginsWithCosts: number;
}

interface SlimCostRow {
  subtotal: unknown;
  totalCost: unknown;
}

function marginStatsFromRows(rows: SlimCostRow[]): ProfitMarginStats {
  let transactionsWithCosts = 0;
  let sumMarginsWithCosts = 0;
  for (const transaction of rows) {
    const revenue = decimalToNumber(transaction.subtotal);
    const cost = transaction.totalCost ? decimalToNumber(transaction.totalCost) : 0;
    if (transaction.totalCost !== null && cost > 0) {
      transactionsWithCosts += 1;
      sumMarginsWithCosts = addMoney(sumMarginsWithCosts, safePercentage(subtractMoney(revenue, cost), revenue));
    }
  }
  return { transactionsWithCosts, sumMarginsWithCosts };
}

function buildProfitSummary(
  revenue: number,
  cogs: number,
  totalTransactions: number,
  margins: ProfitMarginStats,
  period: ProfitPeriod
): ProfitSummary {
  const totalGrossProfit = subtractMoney(revenue, cogs);
  const marginPercent = revenue > 0 ? safePercentage(totalGrossProfit, revenue) : 0;
  const averageTransaction = totalTransactions > 0
    ? roundMoney(divideMoney(revenue, totalTransactions))
    : 0;
  const averageMargin = margins.transactionsWithCosts > 0
    ? roundMoney(divideMoney(margins.sumMarginsWithCosts, margins.transactionsWithCosts))
    : 0;
  const costCoveragePercent = totalTransactions > 0
    ? roundMoney((margins.transactionsWithCosts / totalTransactions) * 100)
    : 0;

  return {
    period,
    revenue: roundMoney(revenue),
    cogs: roundMoney(cogs),
    grossProfit: roundMoney(totalGrossProfit),
    marginPercent,
    transactionCount: totalTransactions,
    averageTransaction,
    averageMargin,
    transactionsWithCosts: margins.transactionsWithCosts,
    costCoveragePercent,
  };
}

/** JS-side stats over slim rows (used when the window is fetched once, A2). */
function profitStatsFromRows(rows: SlimCostRow[]): {
  revenue: number;
  cogs: number;
  count: number;
} & ProfitMarginStats {
  let revenue = 0;
  let cogs = 0;
  let count = 0;
  for (const transaction of rows) {
    revenue = addMoney(revenue, decimalToNumber(transaction.subtotal));
    cogs = addMoney(cogs, transaction.totalCost ? decimalToNumber(transaction.totalCost) : 0);
    count += 1;
  }
  return { revenue, cogs, count, ...marginStatsFromRows(rows) };
}

// A4: one status filter everywhere — voided transactions only are excluded.
const REVENUE_STATUS_FILTER = { not: 'voided' } as const;

export const getProfitSummary = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<ProfitSummary> => {
  const { start, end } = computePeriodDates(startDate, endDate, settings);
  const where = {
    createdAt: { gte: start, lte: end },
    status: REVENUE_STATUS_FILTER,
  };

  const [aggregates, rows] = await Promise.all([
    db.transaction.aggregate({
      where,
      _sum: { subtotal: true, totalCost: true },
      _count: { _all: true },
    }),
    db.transaction.findMany({
      where,
      select: { subtotal: true, totalCost: true },
    }),
  ]);

  const revenue = decimalToNumber(aggregates._sum.subtotal ?? 0);
  const cogs = decimalToNumber(aggregates._sum.totalCost ?? 0);
  const totalTransactions = aggregates._count._all ?? 0;

  return buildProfitSummary(
    revenue,
    cogs,
    totalTransactions,
    marginStatsFromRows(rows),
    { start: startDate, end: endDate }
  );
};

function buildProfitComparison(current: ProfitSummary, previous: ProfitSummary): ProfitComparison {
  const revenueChange = roundMoney(subtractMoney(current.revenue, previous.revenue));
  const revenueChangePercent = safePercentage(revenueChange, previous.revenue);
  const cogsChange = roundMoney(subtractMoney(current.cogs, previous.cogs));
  const cogsChangePercent = safePercentage(cogsChange, previous.cogs);
  const grossProfitChange = roundMoney(subtractMoney(current.grossProfit, previous.grossProfit));
  const grossProfitChangePercent = safePercentage(grossProfitChange, previous.grossProfit);
  const marginChangePp = roundMoney(subtractMoney(current.marginPercent, previous.marginPercent));

  return {
    current,
    previous,
    changes: {
      revenueChange,
      revenueChangePercent,
      cogsChange,
      cogsChangePercent,
      grossProfitChange,
      grossProfitChangePercent,
      marginChangePp,
    },
  };
}

export const getProfitComparison = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<ProfitComparison> => {
  const current = await getProfitSummary(startDate, endDate, settings);
  const { prevStart, prevEnd } = computePreviousPeriod(startDate, endDate);
  const previous = await getProfitSummary(prevStart, prevEnd, settings);

  return buildProfitComparison(current, previous);
};

function computeMarginByCategory(
  rows: Array<SlimCostRow & { id: number; discount: unknown; items: unknown }>,
  productMap: Map<number, { categoryId: number; categoryName: string }>
): CategoryMargin[] {
  const categoryMap = new Map<number, {
    categoryId: number;
    categoryName: string;
    revenue: number;
    cogs: number;
    transactionCount: Set<number>;
    itemsSold: number;
  }>();

  for (const transaction of rows) {
    const items = parseTransactionItems(transaction);
    const fallbackFactor = legacyDiscountFactor(decimalToNumber(transaction.discount), items);
    const subtotal = decimalToNumber(transaction.subtotal);
    const txCost = transaction.totalCost ? decimalToNumber(transaction.totalCost) : 0;

    // Collect valid items first so COGS allocations can be reconciled against
    // the transaction's stored totalCost (largest-revenue item takes the
    // rounding remainder), instead of drifting by a few cents per transaction.
    const txItems: { productInfo: { categoryId: number; categoryName: string }; itemRevenue: number; quantity: number }[] = [];
    const netRevenues = netItemRevenues(items, fallbackFactor, subtotal); // A3: Σ === subtotal in inclusive mode
    items.forEach((item: any, idx: number) => {
      if (!item.productId || typeof item.quantity !== 'number' || typeof item.price !== 'number') {
        return;
      }

      const productInfo = productMap.get(item.productId);
      if (!productInfo) return;

      txItems.push({ productInfo, itemRevenue: netRevenues[idx], quantity: item.quantity });
    });

    // Largest-item-takes-remainder: round each weight-based share, then push
    // the residual cent(s) onto the biggest item so Σ allocations === txCost.
    const itemCogsByIndex = txItems.map(() => 0);
    // A4: weights share the SAME net-of-VAT basis as the numerators (their sum
    // === subtotal), so they partition txCost instead of overshooting by the
    // tax rate and dumping a −rate residual on the largest item.
    const revenueSum = txItems.reduce((sum, txItem) => addMoney(sum, txItem.itemRevenue), 0);
    if (txCost > 0 && revenueSum > 0 && txItems.length > 0) {
      const targetCost = roundMoney(txCost);
      let allocated = 0;
      let largestIdx = 0;
      txItems.forEach((txItem, idx) => {
        itemCogsByIndex[idx] = roundMoney(targetCost * (txItem.itemRevenue / revenueSum));
        allocated = addMoney(allocated, itemCogsByIndex[idx]);
        if (txItem.itemRevenue > txItems[largestIdx].itemRevenue) largestIdx = idx;
      });
      itemCogsByIndex[largestIdx] = addMoney(itemCogsByIndex[largestIdx], subtractMoney(targetCost, allocated));
    }

    txItems.forEach((txItem, idx) => {
      const itemRevenue = txItem.itemRevenue;
      const itemCogs = itemCogsByIndex[idx];

      if (!categoryMap.has(txItem.productInfo.categoryId)) {
        categoryMap.set(txItem.productInfo.categoryId, {
          categoryId: txItem.productInfo.categoryId,
          categoryName: txItem.productInfo.categoryName,
          revenue: 0,
          cogs: 0,
          transactionCount: new Set(),
          itemsSold: 0,
        });
      }

      const cat = categoryMap.get(txItem.productInfo.categoryId)!;
      cat.revenue = addMoney(cat.revenue, itemRevenue);
      cat.cogs = addMoney(cat.cogs, itemCogs);
      cat.transactionCount.add(transaction.id);
      cat.itemsSold += txItem.quantity;
    });
  }

  const results: CategoryMargin[] = [];
  for (const [, cat] of categoryMap) {
    const grossProfit = subtractMoney(cat.revenue, cat.cogs);
    results.push({
      categoryId: cat.categoryId,
      categoryName: cat.categoryName,
      revenue: roundMoney(cat.revenue),
      cogs: roundMoney(cat.cogs),
      grossProfit: roundMoney(grossProfit),
      marginPercent: cat.revenue > 0 ? safePercentage(grossProfit, cat.revenue) : 0,
      transactionCount: cat.transactionCount.size,
      itemsSold: cat.itemsSold,
    });
  }

  results.sort((a, b) => b.revenue - a.revenue);
  return results;
}

export const getMarginByCategory = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<CategoryMargin[]> => {
  const { start, end } = computePeriodDates(startDate, endDate, settings);

  const [transactions, products] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        status: REVENUE_STATUS_FILTER,
      },
      select: {
        id: true,
        subtotal: true,
        totalCost: true,
        discount: true,
        items: true, // legacy Json fallback for transactions without rows
      },
    }),
    // A1: slim id/name/category-only projection
    db.product.findMany({
      select: { id: true, categoryId: true, category: { select: { name: true } } },
    }),
  ]);

  const productMap = new Map<number, { categoryId: number; categoryName: string }>();
  for (const product of products) {
    productMap.set(product.id, {
      categoryId: product.categoryId,
      categoryName: product.category?.name || 'Uncategorized',
    });
  }

  return computeMarginByCategory(transactions, productMap);
};

function computeMarginByProduct(
  rows: Array<{ subtotal: unknown; discount: unknown; items: unknown; transactionItems?: Array<{ productId: number; variantId: number; totalCost: unknown }> }>,
  variantMap: Map<number, {
    productId: number;
    productName: string;
    variantName: string;
    categoryId: number;
    categoryName: string;
    theoreticalCost: number | null;
  }>
): ProductMargin[] {
  const productMetricsMap = new Map<string, {
    productId: number;
    productName: string;
    variantId: number;
    variantName: string;
    categoryId: number;
    categoryName: string;
    revenue: number;
    cogs: number;
    quantitySold: number;
    hasCostData: boolean;
  }>();

  for (const transaction of rows) {
    const items = parseTransactionItems(transaction);
    const fallbackFactor = legacyDiscountFactor(decimalToNumber(transaction.discount), items);

    // At-sale per-item stored costs (TransactionItem.totalCost, see
    // handlers/transactions.ts where they are written), keyed productId_variantId.
    // Rows are consumed 1:1 with parsed JSON items so duplicate lines match correctly.
    const storedCostRows = new Map<string, { totalCost: number | null }[]>();
    for (const ti of transaction.transactionItems ?? []) {
      const rowKey = `${ti.productId}_${ti.variantId}`;
      const rowList = storedCostRows.get(rowKey) ?? [];
      rowList.push({ totalCost: ti.totalCost != null ? decimalToNumber(ti.totalCost) : null });
      storedCostRows.set(rowKey, rowList);
    }

    // Net-of-VAT per-item revenue (A3): Σ per transaction === tx.subtotal in inclusive mode
    const netRevenues = netItemRevenues(items, fallbackFactor, decimalToNumber(transaction.subtotal));

    items.forEach((item: any, idx: number) => {
      if (!item.productId || typeof item.quantity !== 'number' || typeof item.price !== 'number') {
        return;
      }

      const variantId: number = item.variantId ?? item.productId;
      const variantInfo = variantMap.get(variantId);
      if (!variantInfo) return;

      const key = `${item.productId}_${variantId}`;

      if (!productMetricsMap.has(key)) {
        productMetricsMap.set(key, {
          productId: item.productId,
          productName: variantInfo.productName,
          variantId,
          variantName: variantInfo.variantName,
          categoryId: variantInfo.categoryId,
          categoryName: variantInfo.categoryName,
          revenue: 0,
          cogs: 0,
          quantitySold: 0,
          hasCostData: variantInfo.theoreticalCost !== null,
        });
      }

      const metrics = productMetricsMap.get(key)!;
      metrics.revenue = addMoney(metrics.revenue, netRevenues[idx]); // net of VAT = what transaction.subtotal records
      metrics.quantitySold += item.quantity;

      const storedRow = storedCostRows.get(key)?.shift();
      const storedLineCost = storedRow?.totalCost ?? null;
      if (storedLineCost !== null) {
        metrics.cogs = addCost(metrics.cogs, storedLineCost);
        metrics.hasCostData = true;
      } else if (variantInfo.theoreticalCost !== null) {
        // Legacy fallback: no stored at-sale item cost → current recipe cost
        metrics.cogs = addCost(metrics.cogs, multiplyCost(variantInfo.theoreticalCost, item.quantity));
      }
    });
  }

  const results: ProductMargin[] = [];
  for (const [, m] of productMetricsMap) {
    const grossProfit = m.hasCostData ? subtractMoney(m.revenue, m.cogs) : null;
    const marginPercent = m.hasCostData && m.revenue > 0
      ? safePercentage(grossProfit!, m.revenue)
      : null;

    results.push({
      productId: m.productId,
      productName: m.productName,
      variantId: m.variantId,
      variantName: m.variantName,
      categoryId: m.categoryId,
      categoryName: m.categoryName,
      revenue: roundMoney(m.revenue),
      cogs: m.hasCostData ? roundMoney(m.cogs) : null,
      grossProfit: grossProfit !== null ? roundMoney(grossProfit) : null,
      marginPercent,
      quantitySold: m.quantitySold,
      hasCostData: m.hasCostData,
    });
  }

  results.sort((a, b) => b.revenue - a.revenue);
  return results;
}

export const getMarginByProduct = async (
  startDate: string,
  endDate: string,
  limit?: number,
  settings?: SettingsConfig
): Promise<ProductMargin[]> => {
  const { start, end } = computePeriodDates(startDate, endDate, settings);

  const [transactions, variants] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        status: REVENUE_STATUS_FILTER,
      },
      select: {
        id: true,
        subtotal: true,
        discount: true,
        items: true, // legacy Json fallback for transactions without rows
        transactionItems: {
          select: {
            productId: true,
            variantId: true,
            totalCost: true, // at-sale stored line cost
          },
        },
      },
    }),
    // A1: slim catalog projection
    db.productVariant.findMany({
      select: {
        id: true,
        productId: true,
        name: true,
        theoreticalCost: true,
        product: {
          select: { name: true, categoryId: true, category: { select: { name: true } } },
        },
      },
    }),
  ]);

  const variantMap = new Map<number, {
    productId: number;
    productName: string;
    variantName: string;
    categoryId: number;
    categoryName: string;
    theoreticalCost: number | null;
  }>();

  for (const variant of variants) {
    variantMap.set(variant.id, {
      productId: variant.productId,
      productName: variant.product?.name || 'Unknown',
      variantName: variant.name,
      categoryId: variant.product?.categoryId || 0,
      categoryName: variant.product?.category?.name || 'Uncategorized',
      theoreticalCost: variant.theoreticalCost ? decimalToNumber(variant.theoreticalCost) : null,
    });
  }

  const results = computeMarginByProduct(transactions, variantMap);
  return limit ? results.slice(0, limit) : results;
};

function computeMarginTrend(
  rows: Array<SlimCostRow & { createdAt: Date | string }>,
  days: string[],
  config: BusinessDayConfig
): MarginTrendPoint[] {
  // A3: bucket by business day (server-local), one bucket per business day
  const dayMap = new Map<string, { revenue: number; cogs: number; count: number }>();
  for (const day of days) {
    dayMap.set(day, { revenue: 0, cogs: 0, count: 0 });
  }

  for (const tx of rows) {
    const dayKey = businessDayKeyOf(new Date(tx.createdAt), config);
    const entry = dayMap.get(dayKey);
    if (!entry) continue;

    entry.revenue = addMoney(entry.revenue, decimalToNumber(tx.subtotal));
    if (tx.totalCost) {
      entry.cogs = addMoney(entry.cogs, decimalToNumber(tx.totalCost));
    }
    entry.count += 1;
  }

  const trend: MarginTrendPoint[] = [];
  for (const day of days) {
    const entry = dayMap.get(day)!;
    const grossProfit = subtractMoney(entry.revenue, entry.cogs);
    const marginPercent = entry.revenue > 0 ? safePercentage(grossProfit, entry.revenue) : 0;

    trend.push({
      date: day,
      revenue: roundMoney(entry.revenue),
      cogs: roundMoney(entry.cogs),
      grossProfit: roundMoney(grossProfit),
      marginPercent,
      transactionCount: entry.count,
    });
  }

  return trend;
}

export const getMarginTrend = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<MarginTrendPoint[]> => {
  const config = businessDayConfig(settings);
  const { start, end } = computePeriodDates(startDate, endDate, settings);

  // Single query for the entire period (A1: slim projection)
  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: start, lte: end },
      status: REVENUE_STATUS_FILTER,
    },
    select: {
      createdAt: true,
      subtotal: true,
      totalCost: true,
    },
  });

  return computeMarginTrend(transactions, businessDayKeys(startDate, endDate), config);
};

// A2: slim projection shared by every dashboard sub-report (window fetched once)
const dashboardTxSelect = {
  id: true,
  createdAt: true,
  subtotal: true,
  totalCost: true,
  discount: true,
  items: true, // legacy Json fallback for transactions without rows
  transactionItems: {
    select: {
      productId: true,
      variantId: true,
      productName: true,
      price: true,
      quantity: true,
      effectiveTaxRate: true,
      totalCost: true,
    },
  },
} as const;

export const getProfitDashboard = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<ProfitDashboardData> => {
  const config = businessDayConfig(settings);
  const { start, end } = computePeriodDates(startDate, endDate, settings);
  const { prevStart, prevEnd } = computePreviousPeriod(startDate, endDate);
  const prevWindow = computePeriodDates(prevStart, prevEnd, settings);

  // A2: exactly TWO window fetches — the slim current-period projection shared
  // by all sub-reports, plus the slim comparison-period rows. Catalog lookups
  // are id/name/category projections, not window queries.
  const [currentRows, previousRows, products, variants] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        status: REVENUE_STATUS_FILTER,
      },
      select: dashboardTxSelect,
    }),
    db.transaction.findMany({
      where: {
        createdAt: { gte: prevWindow.start, lte: prevWindow.end },
        status: REVENUE_STATUS_FILTER,
      },
      select: { subtotal: true, totalCost: true },
    }),
    db.product.findMany({
      select: { id: true, categoryId: true, category: { select: { name: true } } },
    }),
    db.productVariant.findMany({
      select: {
        id: true,
        productId: true,
        name: true,
        theoreticalCost: true,
        product: {
          select: { name: true, categoryId: true, category: { select: { name: true } } },
        },
      },
    }),
  ]);

  const productMap = new Map<number, { categoryId: number; categoryName: string }>();
  for (const product of products) {
    productMap.set(product.id, {
      categoryId: product.categoryId,
      categoryName: product.category?.name || 'Uncategorized',
    });
  }

  const variantMap = new Map<number, {
    productId: number;
    productName: string;
    variantName: string;
    categoryId: number;
    categoryName: string;
    theoreticalCost: number | null;
  }>();
  for (const variant of variants) {
    variantMap.set(variant.id, {
      productId: variant.productId,
      productName: variant.product?.name || 'Unknown',
      variantName: variant.name,
      categoryId: variant.product?.categoryId || 0,
      categoryName: variant.product?.category?.name || 'Uncategorized',
      theoreticalCost: variant.theoreticalCost ? decimalToNumber(variant.theoreticalCost) : null,
    });
  }

  const currentStats = profitStatsFromRows(currentRows);
  const summary = buildProfitSummary(
    currentStats.revenue,
    currentStats.cogs,
    currentStats.count,
    currentStats,
    { start: startDate, end: endDate }
  );

  const prevStats = profitStatsFromRows(previousRows);
  const previous = buildProfitSummary(
    prevStats.revenue,
    prevStats.cogs,
    prevStats.count,
    prevStats,
    { start: prevStart, end: prevEnd }
  );

  return {
    summary,
    comparison: buildProfitComparison(summary, previous),
    byCategory: computeMarginByCategory(currentRows, productMap),
    byProduct: computeMarginByProduct(currentRows, variantMap),
    trend: computeMarginTrend(currentRows, businessDayKeys(startDate, endDate), config),
  };
};

// ============================================================================
// WAVE 2 — DIMENSIONS: payment mix / staff / till breakdowns. Plain
// SUM/COUNT/GROUP BY in SQL via the scoped client; money math via currency.js
// helpers; revenue basis = stored total (paid split), status != 'voided'.
// ============================================================================

export interface PaymentMixItem {
  paymentMethod: string;
  count: number;
  gross: number;
  tip: number;
  net: number;
}

export interface PaymentMixResult {
  items: PaymentMixItem[];
  summary: { count: number; gross: number; tip: number; net: number };
}

export const getPaymentMix = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<PaymentMixResult> => {
  const { start, end } = computePeriodDates(startDate, endDate, settings);
  const rows = await db.transaction.groupBy({
    by: ['paymentMethod'],
    where: {
      createdAt: { gte: start, lte: end },
      status: REVENUE_STATUS_FILTER,
    },
    _count: { _all: true },
    _sum: { total: true, tip: true },
  });

  const items = rows
    .map((row): PaymentMixItem => {
      const gross = roundMoney(decimalToNumber(row._sum.total ?? 0));
      const tip = roundMoney(decimalToNumber(row._sum.tip ?? 0));
      return {
        paymentMethod: row.paymentMethod,
        count: row._count._all,
        gross,
        tip,
        net: roundMoney(subtractMoney(gross, tip)),
      };
    })
    .sort((a, b) => b.gross - a.gross);

  const summary = items.reduce(
    (acc, item) => ({
      count: acc.count + item.count,
      gross: addMoney(acc.gross, item.gross),
      tip: addMoney(acc.tip, item.tip),
      net: addMoney(acc.net, item.net),
    }),
    { count: 0, gross: 0, tip: 0, net: 0 }
  );

  return { items, summary };
};

export interface StaffPerformanceItem {
  userId: string; // User.publicId UUID — the Int id never crosses the wire
  userName: string;
  txCount: number;
  gross: number;
  tip: number;
  avgTx: number;
}

export const getStaffPerformance = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<{ items: StaffPerformanceItem[] }> => {
  const { start, end } = computePeriodDates(startDate, endDate, settings);
  const rows = await db.transaction.groupBy({
    by: ['userId'],
    where: {
      createdAt: { gte: start, lte: end },
      status: REVENUE_STATUS_FILTER,
    },
    _count: { _all: true },
    _sum: { total: true, tip: true },
  });

  // ONE batched lookup: publicId + name for every contributing user.
  const users = await db.user.findMany({
    where: { id: { in: rows.map(row => row.userId) } },
    select: { id: true, publicId: true, name: true },
  });
  const userById = new Map(users.map(user => [user.id, user]));

  const items = rows
    .map((row): StaffPerformanceItem | null => {
      const user = userById.get(row.userId);
      if (!user) return null; // no user row → publicId unresolvable; never emit the Int id
      const gross = roundMoney(decimalToNumber(row._sum.total ?? 0));
      const txCount = row._count._all;
      return {
        userId: user.publicId,
        userName: user.name,
        txCount,
        gross,
        tip: roundMoney(decimalToNumber(row._sum.tip ?? 0)),
        avgTx: txCount > 0 ? roundMoney(divideMoney(gross, txCount)) : 0,
      };
    })
    .filter((item): item is StaffPerformanceItem => item !== null)
    .sort((a, b) => b.gross - a.gross);

  return { items };
};

export interface TillSalesItem {
  tillId: string; // stringified Int — tills have no publicId
  tillName: string;
  txCount: number;
  gross: number;
}

export const getTillSales = async (
  startDate: string,
  endDate: string,
  settings?: SettingsConfig
): Promise<{ items: TillSalesItem[] }> => {
  const { start, end } = computePeriodDates(startDate, endDate, settings);
  const rows = await db.transaction.groupBy({
    by: ['tillId'],
    where: {
      createdAt: { gte: start, lte: end },
      status: REVENUE_STATUS_FILTER,
    },
    _count: { _all: true },
    _sum: { total: true },
  });

  const tills = await db.till.findMany({
    where: { id: { in: rows.map(row => row.tillId) } },
    select: { id: true, name: true },
  });
  const nameById = new Map(tills.map(till => [till.id, till.name]));

  const items = rows
    .map((row): TillSalesItem => ({
      tillId: String(row.tillId),
      // ponytail: deleted till → empty name; recovering the stored snapshot
      // needs a second query, add it only if orphans show up in practice.
      tillName: nameById.get(row.tillId) ?? '',
      txCount: row._count._all,
      gross: roundMoney(decimalToNumber(row._sum.total ?? 0)),
    }))
    .sort((a, b) => b.gross - a.gross);

  return { items };
};
