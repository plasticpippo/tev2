import { db } from '../db';
import { AnalyticsParams } from '../utils/validation';
import { getBusinessDayRange, parseTimeString, getHoursInBusinessDay } from '../utils/businessDay';
import { addMoney, roundMoney, divideMoney, multiplyMoney, subtractMoney, decimalToNumber, addCost, multiplyCost } from '../utils/money';
import { CONSUMED_TRANSACTION_STATUSES } from '../utils/transaction';
import { Product, Category, Transaction } from '@prisma/client';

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

/**
 * Aggregates product performance data based on the provided parameters
 */
export const aggregateProductPerformance = async (
  params: AnalyticsParams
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

  // Build where clause for filtering transactions
  const whereClause: any = {};

  // Add date range filter if provided
  if (startDate || endDate) {
    whereClause.createdAt = {};
    
    if (startDate) {
      // Check if startTime contains a datetime (YYYY-MM-DDTHH:MM format)
      // The startTime param is the full datetime string if provided
      if (startTime && startTime.includes('T')) {
        // Use exact datetime from startTime parameter
        whereClause.createdAt.gte = new Date(startTime);
      } else {
        // Date-only: use start of day (00:00:00)
        whereClause.createdAt.gte = new Date(`${startDate}T00:00:00Z`);
      }
    }
    
    if (endDate) {
      // Check if endTime contains a datetime (YYYY-MM-DDTHH:MM format)
      // The endTime param is the full datetime string if provided
      if (endTime && endTime.includes('T')) {
        // Use exact datetime from endTime parameter (add 59 seconds for inclusive end)
        const endDateTime = new Date(endTime);
        endDateTime.setSeconds(59);
        endDateTime.setMilliseconds(999);
        whereClause.createdAt.lte = endDateTime;
      } else {
        // Date-only: use end of day (23:59:59.999)
        const endDateTime = new Date(`${endDate}T23:59:59.999Z`);
        whereClause.createdAt.lte = endDateTime;
      }
    }
  } else if (startTime && startTime.includes('T')) {
    // Handle case where only time parameters are provided without dates
    whereClause.createdAt = {};
    whereClause.createdAt.gte = new Date(startTime);
    
    if (endTime && endTime.includes('T')) {
      const endDateTime = new Date(endTime);
      endDateTime.setSeconds(59);
      endDateTime.setMilliseconds(999);
      whereClause.createdAt.lte = endDateTime;
    }
  } else if (endTime && endTime.includes('T')) {
    // Handle case where only endTime is provided
    whereClause.createdAt = {};
    whereClause.createdAt.lte = new Date(endTime);
  }

  // Exclude voided transactions from analytics
  whereClause.status = { not: 'voided' };

  // Get all transactions that match the criteria (rows = item source of truth)
  const transactions = await db.transaction.findMany({
    where: whereClause,
    include: { transactionItems: true },
  });

  // Extract products and categories to map product IDs to names and categories
  const products = await db.product.findMany({
    include: {
      category: true,
    },
  });

  // Create a map of product data for quick lookup
  const productMap = new Map<number, { name: string; categoryId: number; categoryName: string }>();
  products.forEach((product: Product & { category: Category | null }) => {
    productMap.set(product.id, {
      name: product.name,
      categoryId: product.categoryId,
      categoryName: product.category?.name || 'Uncategorized',
    });
  });

  // Group transaction items by product and calculate metrics
  const productMetricsMap = new Map<number, ProductPerformance>();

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
        });
      }

      const productMetrics = productMetricsMap.get(prodId)!;
      productMetrics.totalQuantity += item.quantity;
      productMetrics.totalRevenue = addMoney(productMetrics.totalRevenue, netRevenues[idx]); // net of VAT = what transaction.subtotal records
      productMetrics.transactionCount += 1;
    });
  }

  // Convert map to array and filter by category if specified
  let productMetricsArray = Array.from(productMetricsMap.values());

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

interface SettingsConfig {
  autoStartTime: string;
  businessDayEndHour?: string;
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
export const aggregateHourlySales = async (
  date: string,  // ISO date string "YYYY-MM-DD"
  settings: SettingsConfig
): Promise<HourlySalesResult> => {
  // Get business day range
  const targetDate = new Date(date);
  const { start, end } = getBusinessDayRange(targetDate, {
    autoStartTime: settings.autoStartTime,
    businessDayEndHour: settings.businessDayEndHour,
  });
  
  // Fetch transactions within the business day (excluding voided)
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
  });
  
  // Get start hour and calculate hours in business day
  const { hours: startHours } = parseTimeString(settings.autoStartTime);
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

    // Convert Decimal fields to numbers for calculations
    const txTotal = decimalToNumber(transaction.total);
    const txSubtotal = decimalToNumber(transaction.subtotal);
    const txTax = decimalToNumber(transaction.tax);
    const txTip = decimalToNumber(transaction.tip);
    const txDiscount = decimalToNumber(transaction.discount);

    // For complimentary orders (total is 0 but discount > 0), use pre-discount amount for gross sales
    // This ensures analytics shows actual money in till (0) while tracking the full value of items given
    const isComplimentary = transaction.status === 'complimentary' || (txTotal === 0 && txDiscount > 0);
    const grossAmount = isComplimentary
      ? addMoney(addMoney(txSubtotal, txTax), txTip) // Pre-discount total for complimentary
      : txTotal; // Regular orders use actual total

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
  
  return {
    date,
    businessDayStart: start,
    businessDayEnd: end,
    hourlyData,
    summary: {
      totalSales: roundMoney(totalSales),
      totalTransactions,
      peakHour,
      peakHourTotal,
      averageHourly: roundMoney(divideMoney(totalSales, hoursInDay)),
    },
  };
};

/**
 * Compares hourly sales between two business days
 */
export const compareHourlySales = async (
  date1: string,
  date2: string,
  settings: SettingsConfig
): Promise<ComparisonResult> => {
  const [period1, period2] = await Promise.all([
    aggregateHourlySales(date1, settings),
    aggregateHourlySales(date2, settings),
  ]);
  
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

function parseTransactionItems(
  transaction: Transaction & { transactionItems?: Array<{ productId: number; variantId: number; productName: string; price: unknown; quantity: number; effectiveTaxRate?: unknown }> }
): any[] {
  // Source of truth: relational TransactionItem rows; fall back to the legacy
  // items Json when a transaction has no rows (pre-backfill / legacy data).
  if (transaction.transactionItems && transaction.transactionItems.length > 0) {
    return transaction.transactionItems.map((row) => ({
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
  if (Array.isArray(transaction.items)) {
    items = transaction.items as any;
  } else if (typeof transaction.items === 'string') {
    try {
      const parsed = JSON.parse(transaction.items);
      if (Array.isArray(parsed)) {
        items = parsed;
      }
    } catch (e) {
      console.error('Error parsing transaction items:', e);
    }
  } else if (typeof transaction.items === 'object' && transaction.items !== null) {
    items = (transaction.items as unknown) as any[];
  }
  return items;
}

function computePeriodDates(startDate: string, endDate: string): { start: Date; end: Date } {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T23:59:59.999Z`);
  return { start, end };
}

function computePreviousPeriod(startDate: string, endDate: string): { prevStart: string; prevEnd: string } {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T23:59:59.999Z`);
  const durationMs = end.getTime() - start.getTime();
  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(prevEnd.getTime() - durationMs);
  return {
    prevStart: prevStart.toISOString().split('T')[0],
    prevEnd: prevEnd.toISOString().split('T')[0],
  };
}

export const getProfitSummary = async (
  startDate: string,
  endDate: string
): Promise<ProfitSummary> => {
  const { start, end } = computePeriodDates(startDate, endDate);

  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: start, lte: end },
      status: { in: [...CONSUMED_TRANSACTION_STATUSES] },
    },
  });

  let totalRevenue = 0;
  let totalCOGS = 0;
  let totalGrossProfit: number;
  let totalTransactions = 0;
  let transactionsWithCosts = 0;
  let sumMarginsWithCosts = 0;

  for (const transaction of transactions) {
    const revenue = decimalToNumber(transaction.subtotal);
    const cost = transaction.totalCost ? decimalToNumber(transaction.totalCost) : 0;
    const hasCost = transaction.totalCost !== null && cost > 0;

    totalRevenue = addMoney(totalRevenue, revenue);
    totalCOGS = addMoney(totalCOGS, cost);
    totalTransactions += 1;

    if (hasCost) {
      transactionsWithCosts += 1;
      const margin = safePercentage(subtractMoney(revenue, cost), revenue);
      sumMarginsWithCosts = addMoney(sumMarginsWithCosts, margin);
    }

    totalTransactions += 0;
  }

  totalGrossProfit = subtractMoney(totalRevenue, totalCOGS);
  const marginPercent = totalRevenue > 0
    ? safePercentage(totalGrossProfit, totalRevenue)
    : 0;
  const averageTransaction = totalTransactions > 0
    ? roundMoney(divideMoney(totalRevenue, totalTransactions))
    : 0;
  const averageMargin = transactionsWithCosts > 0
    ? roundMoney(divideMoney(sumMarginsWithCosts, transactionsWithCosts))
    : 0;
  const costCoveragePercent = totalTransactions > 0
    ? roundMoney((transactionsWithCosts / totalTransactions) * 100)
    : 0;

  return {
    period: { start: startDate, end: endDate },
    revenue: roundMoney(totalRevenue),
    cogs: roundMoney(totalCOGS),
    grossProfit: roundMoney(totalGrossProfit),
    marginPercent,
    transactionCount: totalTransactions,
    averageTransaction,
    averageMargin,
    transactionsWithCosts,
    costCoveragePercent,
  };
};

export const getProfitComparison = async (
  startDate: string,
  endDate: string
): Promise<ProfitComparison> => {
  const current = await getProfitSummary(startDate, endDate);
  const { prevStart, prevEnd } = computePreviousPeriod(startDate, endDate);
  const previous = await getProfitSummary(prevStart, prevEnd);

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
};

export const getMarginByCategory = async (
  startDate: string,
  endDate: string
): Promise<CategoryMargin[]> => {
  const { start, end } = computePeriodDates(startDate, endDate);

  const [transactions, products] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        status: { in: [...CONSUMED_TRANSACTION_STATUSES] },
      },
    }),
    db.product.findMany({
      include: { category: true },
    }),
  ]);

  const productMap = new Map<number, { categoryId: number; categoryName: string }>();
  for (const product of products) {
    productMap.set(product.id, {
      categoryId: product.categoryId,
      categoryName: product.category?.name || 'Uncategorized',
    });
  }

  const categoryMap = new Map<number, {
    categoryId: number;
    categoryName: string;
    revenue: number;
    cogs: number;
    transactionCount: Set<number>;
    itemsSold: number;
  }>();

  for (const transaction of transactions) {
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
};

export const getMarginByProduct = async (
  startDate: string,
  endDate: string,
  limit?: number
): Promise<ProductMargin[]> => {
  const { start, end } = computePeriodDates(startDate, endDate);

  const [transactions, variants] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        status: { in: [...CONSUMED_TRANSACTION_STATUSES] },
      },
      include: { transactionItems: true },
    }),
    db.productVariant.findMany({
      include: {
        product: {
          include: { category: true },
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

  for (const transaction of transactions) {
    const items = parseTransactionItems(transaction);
    const fallbackFactor = legacyDiscountFactor(decimalToNumber(transaction.discount), items);

    // At-sale per-item stored costs (TransactionItem.totalCost, see
    // handlers/transactions.ts where they are written), keyed productId_variantId.
    // Rows are consumed 1:1 with parsed JSON items so duplicate lines match correctly.
    const storedCostRows = new Map<string, { totalCost: number | null }[]>();
    for (const ti of transaction.transactionItems ?? []) {
      const rowKey = `${ti.productId}_${ti.variantId}`;
      const rows = storedCostRows.get(rowKey) ?? [];
      rows.push({ totalCost: ti.totalCost != null ? decimalToNumber(ti.totalCost) : null });
      storedCostRows.set(rowKey, rows);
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
  return limit ? results.slice(0, limit) : results;
};

export const getMarginTrend = async (
  startDate: string,
  endDate: string
): Promise<MarginTrendPoint[]> => {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T23:59:59.999Z`);

  // Build day list using UTC date strings to match the UTC query window
  const days: string[] = [];
  const current = new Date(start);
  while (current <= end) {
    days.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }

  // Single query for the entire period
  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: start, lte: end },
      status: { in: [...CONSUMED_TRANSACTION_STATUSES] },
    },
    select: {
      createdAt: true,
      subtotal: true,
      totalCost: true,
    },
  });

  // Group by day using UTC date strings so buckets match the query window
  const dayMap = new Map<string, { revenue: number; cogs: number; count: number }>();
  for (const day of days) {
    dayMap.set(day, { revenue: 0, cogs: 0, count: 0 });
  }

  for (const tx of transactions) {
    const dayKey = tx.createdAt.toISOString().slice(0, 10);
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
};

export const getProfitDashboard = async (
  startDate: string,
  endDate: string
): Promise<ProfitDashboardData> => {
  const [summary, byCategory, byProduct, trend] = await Promise.all([
    getProfitSummary(startDate, endDate),
    getMarginByCategory(startDate, endDate),
    getMarginByProduct(startDate, endDate),
    getMarginTrend(startDate, endDate),
  ]);

  let comparison: ProfitComparison | null;
  try {
    comparison = await getProfitComparison(startDate, endDate);
  } catch {
    comparison = null;
  }

  return {
    summary,
    comparison,
    byCategory,
    byProduct,
    trend,
  };
};