import {
  aggregateProductPerformance,
  aggregateHourlySales,
  getProfitSummary,
  getProfitComparison,
  getMarginByCategory,
  getMarginByProduct,
  getMarginTrend,
  getProfitDashboard,
} from '../services/analyticsService';
import { Decimal } from '@prisma/client/runtime/library';
import { addMoney, roundMoney, divideMoney, subtractMoney } from '../utils/money';
import { getBusinessDayRange, parseTimeString, getHoursInBusinessDay } from '../utils/businessDay';

jest.mock('../prisma', () => ({
  prisma: {
    transaction: {
      findMany: jest.fn(),
      aggregate: jest.fn(),
    },
    product: {
      findMany: jest.fn(),
    },
    productVariant: {
      findMany: jest.fn(),
    },
  },
}));

const mockPrisma = require('../prisma').prisma;

function makeTransaction(overrides: {
  id?: number;
  subtotal?: number;
  totalCost?: number | null;
  status?: string;
  createdAt?: Date;
  items?: any[];
  transactionItems?: any[];
  discount?: number;
  tax?: number;
  tip?: number;
  total?: number;
}) {
  return {
    id: overrides.id ?? 1,
    items: overrides.items ?? [],
    subtotal: new Decimal(overrides.subtotal ?? 100),
    tax: new Decimal(overrides.tax ?? 10),
    tip: new Decimal(overrides.tip ?? 0),
    total: new Decimal(overrides.total ?? 110),
    discount: new Decimal(overrides.discount ?? 0),
    discountReason: null,
    status: overrides.status ?? 'completed',
    paymentMethod: 'cash',
    userId: 1,
    userName: 'admin',
    tillId: 1,
    tillName: 'Till 1',
    createdAt: overrides.createdAt ?? new Date('2026-04-10T12:00:00'),
    version: 0,
    idempotencyKey: null,
    idempotencyCreatedAt: null,
    totalCost: overrides.totalCost !== undefined && overrides.totalCost !== null
      ? new Decimal(overrides.totalCost)
      : new Decimal(0),
    costCalculatedAt: overrides.totalCost ? new Date() : null,
    grossMargin: overrides.totalCost !== undefined && overrides.totalCost !== null
      ? new Decimal((overrides.subtotal ?? 100) - overrides.totalCost)
      : null,
    marginPercent: overrides.totalCost !== undefined && overrides.totalCost !== null
      ? new Decimal(((overrides.subtotal ?? 100) - overrides.totalCost) / (overrides.subtotal ?? 100) * 100)
      : null,
    voidedAt: null,
    voidReason: null,
    voidedBy: null,
    transactionItems: overrides.transactionItems ?? [],  // legacy-Json shape by default; tests set rows to exercise the rows path
  } as any;
}

const decimalSum = (rows: any[], field: string): Decimal =>
  new Decimal(
    Number(
      rows
        .reduce((sum, r) => sum + (r[field] !== null && r[field] !== undefined ? Number(r[field]) : 0), 0)
        .toFixed(2)
    )
  );

// A1: getProfitSummary reads plain SUMs/COUNT from Prisma aggregate and the
// per-transaction margin stats from a slim findMany — keep both mocks
// consistent with the same fixture window.
function mockTxWindows(...windows: any[][]) {
  windows.forEach(rows => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce(rows);
    mockPrisma.transaction.aggregate.mockResolvedValueOnce({
      _sum: { subtotal: decimalSum(rows, 'subtotal'), totalCost: decimalSum(rows, 'totalCost') },
      _count: { _all: rows.length },
    });
  });
}

// ============================================================================
// PARITY ORACLE: the pre-refactor (master @951f578) algorithms, copied here so
// arithmetic refactors (A1) can be proven number-identical on the same fixture.
// ============================================================================

function oldSafePercentage(value: number, total: number): number {
  if (total === 0 || !isFinite(total) || !isFinite(value)) {
    return value > 0 ? 100 : 0;
  }
  return roundMoney((value / total) * 100);
}

/** Old getProfitSummary loop (UTC window is irrelevant here — data is mocked). */
function oldProfitSummary(transactions: any[]) {
  let totalRevenue = 0;
  let totalCOGS = 0;
  let totalTransactions = 0;
  let transactionsWithCosts = 0;
  let sumMarginsWithCosts = 0;

  for (const transaction of transactions) {
    const revenue = Number(transaction.subtotal);
    const cost = transaction.totalCost ? Number(transaction.totalCost) : 0;
    const hasCost = transaction.totalCost !== null && cost > 0;

    totalRevenue = addMoney(totalRevenue, revenue);
    totalCOGS = addMoney(totalCOGS, cost);
    totalTransactions += 1;

    if (hasCost) {
      transactionsWithCosts += 1;
      const margin = oldSafePercentage(subtractMoney(revenue, cost), revenue);
      sumMarginsWithCosts = addMoney(sumMarginsWithCosts, margin);
    }

    totalTransactions += 0; // dead line in old code — kept for byte-faithful parity
  }

  const totalGrossProfit = subtractMoney(totalRevenue, totalCOGS);
  const marginPercent = totalRevenue > 0 ? oldSafePercentage(totalGrossProfit, totalRevenue) : 0;
  return {
    revenue: roundMoney(totalRevenue),
    cogs: roundMoney(totalCOGS),
    grossProfit: roundMoney(totalGrossProfit),
    marginPercent,
    transactionCount: totalTransactions,
    averageTransaction: totalTransactions > 0 ? roundMoney(divideMoney(totalRevenue, totalTransactions)) : 0,
    averageMargin: transactionsWithCosts > 0 ? roundMoney(divideMoney(sumMarginsWithCosts, transactionsWithCosts)) : 0,
    transactionsWithCosts,
    costCoveragePercent: totalTransactions > 0 ? roundMoney((transactionsWithCosts / totalTransactions) * 100) : 0,
  };
}

/**
 * Old hourly aggregation (master @951f578), including the complimentary
 * pre-discount special case. For plain completed transactions both algorithms
 * must tie exactly (parity); the complimentary divergence is intentional A4
 * behavior and has its own new-behavior test.
 */
function oldHourlySales(transactions: any[], settings: { autoStartTime: string; businessDayEndHour?: string }) {
  const targetDate = new Date('2026-04-10');
  const { start, end } = getBusinessDayRange(targetDate, settings);
  const inWindow = transactions.filter((t: any) => t.createdAt >= start && t.createdAt <= end);
  const { hours: startHours } = parseTimeString(settings.autoStartTime);
  const hoursInDay = getHoursInBusinessDay(settings.autoStartTime, settings.businessDayEndHour);

  const hourlyBuckets: Map<string, { total: number; count: number }> = new Map();
  for (let i = 0; i < hoursInDay; i++) {
    const hour = (startHours + i) % 24;
    hourlyBuckets.set(`${hour.toString().padStart(2, '0')}:00`, { total: 0, count: 0 });
  }

  let totalSales = 0;
  let totalTransactions = 0;
  for (const transaction of inWindow) {
    const transactionHour = new Date(transaction.createdAt).getHours();
    let hoursSinceStart = transactionHour - startHours;
    if (hoursSinceStart < 0) hoursSinceStart += 24;
    const label = `${((startHours + hoursSinceStart) % 24).toString().padStart(2, '0')}:00`;

    const txTotal = Number(transaction.total);
    const txSubtotal = Number(transaction.subtotal);
    const txTax = Number(transaction.tax);
    const txTip = Number(transaction.tip);
    const txDiscount = Number(transaction.discount);

    const isComplimentary = transaction.status === 'complimentary' || (txTotal === 0 && txDiscount > 0);
    const grossAmount = isComplimentary
      ? addMoney(addMoney(txSubtotal, txTax), txTip)
      : txTotal;

    const bucket = hourlyBuckets.get(label)!;
    bucket.total = addMoney(bucket.total, grossAmount);
    bucket.count += 1;
    totalSales = addMoney(totalSales, grossAmount);
    totalTransactions += 1;
  }

  const hourlyData = Array.from(hourlyBuckets.entries()).map(([hour, data]) => ({
    hour,
    total: roundMoney(data.total),
    transactionCount: data.count,
    averageTransaction: data.count > 0 ? roundMoney(divideMoney(data.total, data.count)) : 0,
  }));

  return {
    hourlyData,
    summary: {
      totalSales: roundMoney(totalSales),
      totalTransactions,
      averageHourly: roundMoney(divideMoney(totalSales, hoursInDay)),
    },
  };
}

/**
 * Old product-performance aggregation (master @951f578) for exclusive/zero-VAT
 * fixtures (netItemRevenues is unchanged by the refactor and identical to
 * price×quantity there; the inclusive-mode math has its own dedicated tests).
 */
function oldProductPerformance(transactions: any[], products: any[], params: { categoryId?: number; productId?: number; sortBy?: string; sortOrder?: string }) {
  const productMap = new Map<number, { name: string; categoryId: number; categoryName: string }>();
  products.forEach((product: any) => {
    productMap.set(product.id, {
      name: product.name,
      categoryId: product.categoryId,
      categoryName: product.category?.name || 'Uncategorized',
    });
  });

  const productMetricsMap = new Map<number, any>();
  for (const transaction of transactions) {
    for (const item of transaction.items) {
      if (!item.productId || typeof item.quantity !== 'number' || typeof item.price !== 'number') continue;
      const productInfo = productMap.get(item.productId);
      if (!productInfo) continue;
      if (!productMetricsMap.has(item.productId)) {
        productMetricsMap.set(item.productId, {
          id: item.productId,
          name: productInfo.name,
          categoryId: productInfo.categoryId,
          categoryName: productInfo.categoryName,
          totalQuantity: 0,
          totalRevenue: 0,
          averagePrice: 0,
          transactionCount: 0,
        });
      }
      const m = productMetricsMap.get(item.productId);
      m.totalQuantity += item.quantity;
      m.totalRevenue = addMoney(m.totalRevenue, item.price * item.quantity);
      m.transactionCount += 1;
    }
  }

  let arr = Array.from(productMetricsMap.values());
  if (params.categoryId) arr = arr.filter(p => p.categoryId === params.categoryId);
  if (params.productId) arr = arr.filter(p => p.id === params.productId);
  arr.forEach(p => { if (p.totalQuantity > 0) p.averagePrice = roundMoney(divideMoney(p.totalRevenue, p.totalQuantity)); });
  arr.sort((a, b) => (params.sortOrder === 'asc' ? 1 : -1) * (
    params.sortBy === 'quantity' ? a.totalQuantity - b.totalQuantity
      : params.sortBy === 'name' ? a.name.localeCompare(b.name)
        : a.totalRevenue - b.totalRevenue
  ));
  return arr;
}

describe('analyticsService - Profit Analytics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  // ========================================
  // getProfitSummary
  // ========================================
  describe('getProfitSummary', () => {
    it('should return correct summary for transactions with cost data', async () => {
      const rows = [
        makeTransaction({ id: 1, subtotal: 200, totalCost: 60 }),
        makeTransaction({ id: 2, subtotal: 150, totalCost: 45 }),
        makeTransaction({ id: 3, subtotal: 100, totalCost: null }),
      ];
      mockTxWindows(rows);

      const result = await getProfitSummary('2026-04-01', '2026-04-10');

      expect(result.period).toEqual({ start: '2026-04-01', end: '2026-04-10' });
      expect(result.revenue).toBe(450);
      expect(result.cogs).toBe(105);
      expect(result.grossProfit).toBe(345);
      expect(result.transactionCount).toBe(3);
      expect(result.transactionsWithCosts).toBe(2);
      expect(result.costCoveragePercent).toBeGreaterThan(60);
      expect(result.costCoveragePercent).toBeLessThan(70);
    });

    it('should return zeros when no transactions exist', async () => {
      mockTxWindows([]);

      const result = await getProfitSummary('2026-04-01', '2026-04-10');

      expect(result.revenue).toBe(0);
      expect(result.cogs).toBe(0);
      expect(result.grossProfit).toBe(0);
      expect(result.transactionCount).toBe(0);
      expect(result.marginPercent).toBe(0);
      expect(result.averageTransaction).toBe(0);
      expect(result.transactionsWithCosts).toBe(0);
      expect(result.costCoveragePercent).toBe(0);
    });

    it('should handle transactions where all have cost data', async () => {
      mockTxWindows([makeTransaction({ id: 1, subtotal: 100, totalCost: 30 })]);

      const result = await getProfitSummary('2026-04-01', '2026-04-10');

      expect(result.transactionsWithCosts).toBe(1);
      expect(result.costCoveragePercent).toBe(100);
      expect(result.averageMargin).toBeGreaterThan(0);
    });

    it('should include complimentary transactions in COGS but not revenue', async () => {
      mockTxWindows([makeTransaction({ id: 1, subtotal: 0, totalCost: 1.5, status: 'complimentary' })]);

      const result = await getProfitSummary('2026-04-01', '2026-04-10');

      expect(result.transactionCount).toBe(1);
      expect(result.revenue).toBe(0);
      expect(result.cogs).toBe(1.5);
      expect(result.grossProfit).toBe(-1.5);
      expect(result.transactionsWithCosts).toBe(1);
    });

    it('should calculate margin percent correctly', async () => {
      mockTxWindows([makeTransaction({ id: 1, subtotal: 100, totalCost: 25 })]);

      const result = await getProfitSummary('2026-04-01', '2026-04-10');

      expect(result.marginPercent).toBe(75);
    });

    // A1 PARITY: refactored aggregation must reproduce the old JS loop exactly.
    it('PARITY: matches the pre-refactor aggregation algorithm on the same fixture', async () => {
      const rows = [
        makeTransaction({ id: 1, subtotal: 200, totalCost: 60 }),
        makeTransaction({ id: 2, subtotal: 150.55, totalCost: 45.25 }),
        makeTransaction({ id: 3, subtotal: 100, totalCost: null }),
        makeTransaction({ id: 4, subtotal: 0, totalCost: 2, status: 'complimentary' }),
        makeTransaction({ id: 5, subtotal: 33.33, totalCost: 0 }),
      ];
      mockTxWindows(rows);

      const result = await getProfitSummary('2026-04-01', '2026-04-10');
      const legacy = oldProfitSummary(rows);

      expect(result.revenue).toBe(legacy.revenue);
      expect(result.cogs).toBe(legacy.cogs);
      expect(result.grossProfit).toBe(legacy.grossProfit);
      expect(result.marginPercent).toBe(legacy.marginPercent);
      expect(result.transactionCount).toBe(legacy.transactionCount);
      expect(result.averageTransaction).toBe(legacy.averageTransaction);
      expect(result.averageMargin).toBe(legacy.averageMargin);
      expect(result.transactionsWithCosts).toBe(legacy.transactionsWithCosts);
      expect(result.costCoveragePercent).toBe(legacy.costCoveragePercent);
    });

    // A4: unified status filter — voided excluded, everything else kept.
    it('A4: filters with status != voided (not an allow-list)', async () => {
      mockTxWindows([]);

      await getProfitSummary('2026-04-01', '2026-04-10');

      expect(mockPrisma.transaction.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { not: 'voided' } }),
        })
      );
      expect(mockPrisma.transaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { not: 'voided' } }),
        })
      );
    });
  });

  // ========================================
  // getProfitComparison
  // ========================================
  describe('getProfitComparison', () => {
    it('should compare current vs previous period', async () => {
      // First call: current period, Second call: previous period
      mockTxWindows(
        [makeTransaction({ id: 1, subtotal: 200, totalCost: 60 })],
        [makeTransaction({ id: 2, subtotal: 150, totalCost: 50 })],
      );

      const result = await getProfitComparison('2026-04-08', '2026-04-10');

      expect(result.current.revenue).toBe(200);
      expect(result.previous.revenue).toBe(150);
      expect(result.changes.revenueChange).toBe(50);
      expect(result.changes.revenueChangePercent).toBeGreaterThan(0);
    });

    it('should handle previous period with no transactions', async () => {
      mockTxWindows(
        [makeTransaction({ id: 1, subtotal: 100, totalCost: 30 })],
        [],
      );

      const result = await getProfitComparison('2026-04-08', '2026-04-10');

      expect(result.current.revenue).toBe(100);
      expect(result.previous.revenue).toBe(0);
      expect(result.changes.revenueChange).toBe(100);
    });
  });

  // ========================================
  // getMarginByCategory
  // ========================================
  describe('getMarginByCategory', () => {
    it('should aggregate margins by category', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 100,
          totalCost: 30,
          items: [
            { productId: 1, variantId: 1, quantity: 2, price: 50 },
          ],
        }),
      ]);

      mockPrisma.product.findMany.mockResolvedValue([
        {
          id: 1,
          name: 'Test Product',
          categoryId: 1,
          category: { id: 1, name: 'Spirits', visibleTillIds: null },
          variants: [],
        } as any,
      ]);

      const result = await getMarginByCategory('2026-04-01', '2026-04-10');

      expect(result).toHaveLength(1);
      expect(result[0].categoryName).toBe('Spirits');
      expect(result[0].revenue).toBe(100);
      expect(result[0].cogs).toBe(30);
      expect(result[0].itemsSold).toBe(2);
    });

    it('should return empty array when no transactions', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);
      mockPrisma.product.findMany.mockResolvedValue([]);

      const result = await getMarginByCategory('2026-04-01', '2026-04-10');

      expect(result).toEqual([]);
    });

    // A3/A4: inclusive tax mode — stored line prices are GROSS of VAT while
    // transaction.subtotal is NET. Canonical scenario: 3×€10.00 @ 22%
    // inclusive with a −€1 order discount → paid line 29.00, stored
    // subtotal 29.00/1.22 = 23.77. Per-item revenue must be net so it ties.
    it('should report net-of-VAT revenue equal to the stored subtotal in inclusive mode', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 23.77,
          tax: 5.23,
          discount: 1,
          totalCost: 10,
          items: [
            { productId: 1, variantId: 1, quantity: 3, price: 10, effectiveTaxRate: 0.22 },
          ],
        }),
      ]);

      mockPrisma.product.findMany.mockResolvedValue([
        {
          id: 1,
          name: 'Test Product',
          categoryId: 1,
          category: { id: 1, name: 'Spirits', visibleTillIds: null },
          variants: [],
        } as any,
      ]);

      const result = await getMarginByCategory('2026-04-01', '2026-04-10');

      expect(result).toHaveLength(1);
      // Σ per-item revenue === stored subtotal (23.77), not the 29.00 gross line
      expect(result[0].revenue).toBe(23.77);
      expect(result[0].cogs).toBe(10);
      expect(result[0].grossProfit).toBe(13.77);
    });

    // A4: COGS weights must use the same net basis as the numerators — mixing
    // gross numerator with net subtotal made weights sum to 1+rate and dumped
    // a −22% residual on the largest item (10.00 → 1.88/4.06/4.06).
    it('should allocate COGS on a consistent net basis in inclusive mode', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 24.6,
          tax: 5.4,
          totalCost: 10,
          items: [
            { productId: 1, variantId: 1, quantity: 1, price: 10, effectiveTaxRate: 0.22 },
            { productId: 2, variantId: 2, quantity: 1, price: 10, effectiveTaxRate: 0.22 },
            { productId: 3, variantId: 3, quantity: 1, price: 10, effectiveTaxRate: 0.22 },
          ],
        }),
      ]);

      mockPrisma.product.findMany.mockResolvedValue([
        { id: 1, name: 'A', categoryId: 1, category: { id: 1, name: 'A', visibleTillIds: null }, variants: [] },
        { id: 2, name: 'B', categoryId: 2, category: { id: 2, name: 'B', visibleTillIds: null }, variants: [] },
        { id: 3, name: 'C', categoryId: 3, category: { id: 3, name: 'C', visibleTillIds: null }, variants: [] },
      ] as any[]);

      const result = await getMarginByCategory('2026-04-01', '2026-04-10');

      expect(result).toHaveLength(3);
      // Each line nets to 10.00/1.22 = 8.20; Σ revenue === stored subtotal 24.60
      expect(result.map(r => r.revenue)).toEqual([8.2, 8.2, 8.2]);
      // Even 10.00/3 split with the rounding remainder on the largest item
      expect(result.map(r => r.cogs)).toEqual([3.34, 3.33, 3.33]);
    });

    // A4: unified status filter
    it('A4: filters with status != voided', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);
      mockPrisma.product.findMany.mockResolvedValue([]);

      await getMarginByCategory('2026-04-01', '2026-04-10');

      expect(mockPrisma.transaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { not: 'voided' } }),
        })
      );
    });
  });

  // ========================================
  // getMarginByProduct
  // ========================================
  describe('getMarginByProduct', () => {
    it('should calculate per-product margins using theoreticalCost', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 100,
          totalCost: 30,
          items: [
            { productId: 1, variantId: 10, quantity: 2, price: 50 },
          ],
        }),
      ]);

      mockPrisma.productVariant.findMany.mockResolvedValue([
        {
          id: 10,
          productId: 1,
          name: 'Mojito',
          price: new Decimal(50),
          isFavourite: false,
          themeColor: 'slate',
          taxRateId: null,
          theoreticalCost: new Decimal(15),
          currentMargin: new Decimal(70),
          lastCostCalc: new Date(),
          costStatus: 'current',
          product: {
            id: 1,
            name: 'Mojito',
            categoryId: 1,
            category: { id: 1, name: 'Cocktails', visibleTillIds: null },
            variants: [],
          },
        } as any,
      ]);

      const result = await getMarginByProduct('2026-04-01', '2026-04-10');

      expect(result.length).toBeGreaterThan(0);
      const mojito = result.find(r => r.variantId === 10);
      expect(mojito).toBeDefined();
      expect(mojito!.revenue).toBe(100);
      expect(mojito!.cogs).toBe(30);
      expect(mojito!.quantitySold).toBe(2);
      expect(mojito!.hasCostData).toBe(true);
    });

    it('should prefer at-sale stored item cost over current theoreticalCost', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 50,
          totalCost: 2,
          items: [
            { productId: 1, variantId: 10, quantity: 1, price: 50 },
          ],
          transactionItems: [
            {
              productId: 1,
              variantId: 10,
              quantity: 1,
              price: new Decimal(50),
              unitCost: new Decimal(2),
              totalCost: new Decimal(2), // cost at sale time
            },
          ],
        }),
      ]);

      mockPrisma.productVariant.findMany.mockResolvedValue([
        {
          id: 10,
          productId: 1,
          name: 'Mojito',
          theoreticalCost: new Decimal(2.5), // standardCost raised after the sale
          product: {
            id: 1,
            name: 'Mojito',
            categoryId: 1,
            category: { id: 1, name: 'Cocktails', visibleTillIds: null },
            variants: [],
          },
        } as any,
      ]);

      const result = await getMarginByProduct('2026-04-01', '2026-04-10');

      const mojito = result.find(r => r.variantId === 10);
      expect(mojito).toBeDefined();
      expect(mojito!.cogs).toBe(2); // stored at-sale cost, not the current 2.5
      expect(mojito!.hasCostData).toBe(true);
    });

    it('should apply limit parameter', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);
      mockPrisma.productVariant.findMany.mockResolvedValue([]);

      const result = await getMarginByProduct('2026-04-01', '2026-04-10', 5);

      expect(result).toEqual([]);
    });

    // A3: product margin revenue must be net of VAT in inclusive mode, tying
    // to transaction.subtotal (canonical: 3×€10.00 @ 22% inclusive, −€1 →
    // paid line 29.00 → net 23.77 === stored subtotal).
    it('should report net-of-VAT revenue in inclusive mode', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 23.77,
          tax: 5.23,
          discount: 1,
          totalCost: 10,
          items: [
            { productId: 1, variantId: 10, quantity: 3, price: 10, effectiveTaxRate: 0.22 },
          ],
        }),
      ]);

      mockPrisma.productVariant.findMany.mockResolvedValue([
        {
          id: 10,
          productId: 1,
          name: 'Beer',
          theoreticalCost: new Decimal(2),
          product: {
            id: 1,
            name: 'Beer',
            categoryId: 1,
            category: { id: 1, name: 'Drinks', visibleTillIds: null },
            variants: [],
          },
        } as any,
      ]);

      const result = await getMarginByProduct('2026-04-01', '2026-04-10');

      const beer = result.find(r => r.variantId === 10);
      expect(beer).toBeDefined();
      expect(beer!.revenue).toBe(23.77); // not the 29.00 gross line
      expect(beer!.cogs).toBe(6);
      expect(beer!.quantitySold).toBe(3);
    });
  });

  // ========================================
  // getMarginTrend
  // ========================================
  describe('getMarginTrend', () => {
    it('should return daily trend data from a single query', async () => {
      // Use UTC dates to avoid timezone issues with toISOString()
      const apr1 = new Date('2026-04-01T12:00:00Z');
      const apr1b = new Date('2026-04-01T18:00:00Z');
      const apr2 = new Date('2026-04-02T14:00:00Z');

      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 200,
          totalCost: 60,
          createdAt: apr1,
        }),
        makeTransaction({
          id: 2,
          subtotal: 100,
          totalCost: 30,
          createdAt: apr1b,
        }),
        makeTransaction({
          id: 3,
          subtotal: 150,
          totalCost: 40,
          createdAt: apr2,
        }),
      ]);

      const result = await getMarginTrend('2026-04-01', '2026-04-02');

      expect(result).toHaveLength(2);

      // Group by UTC date to avoid timezone issues
      const day1 = result.find(r => r.date === '2026-04-01');
      const day2 = result.find(r => r.date === '2026-04-02');

      expect(day1).toBeDefined();
      expect(day1!.revenue).toBe(300);
      expect(day1!.cogs).toBe(90);
      expect(day1!.transactionCount).toBe(2);

      expect(day2).toBeDefined();
      expect(day2!.revenue).toBe(150);
      expect(day2!.cogs).toBe(40);
      expect(day2!.transactionCount).toBe(1);
    });

    it('should return zero-revenue days when no transactions exist', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);

      const result = await getMarginTrend('2026-04-01', '2026-04-03');

      expect(result).toHaveLength(3);
      result.forEach(point => {
        expect(point.revenue).toBe(0);
        expect(point.cogs).toBe(0);
        expect(point.transactionCount).toBe(0);
        expect(point.marginPercent).toBe(0);
      });
    });

    it('should handle transactions without cost data', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({
          id: 1,
          subtotal: 100,
          totalCost: null,
          createdAt: new Date('2026-04-01T12:00:00Z'),
        }),
      ]);

      const result = await getMarginTrend('2026-04-01', '2026-04-01');

      expect(result).toHaveLength(1);
      expect(result[0].revenue).toBe(100);
      expect(result[0].cogs).toBe(0);
      expect(result[0].grossProfit).toBe(100);
      expect(result[0].marginPercent).toBe(100);
    });

    it('should use a single database query regardless of date range', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);

      await getMarginTrend('2026-04-01', '2026-04-30');

      expect(mockPrisma.transaction.findMany).toHaveBeenCalledTimes(1);
    });

    // A3: with a businessDayEndHour of 06:00, a transaction at 04:00 local on
    // Apr 2 belongs to Apr 1's business day — ONE bucket per business day.
    it('A3: buckets by business day, not UTC midnight', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        // 04:00 local on Apr 2 → previous business day (Apr 1, ends 06:00)
        makeTransaction({ id: 1, subtotal: 100, totalCost: 10, createdAt: new Date('2026-04-02T04:00:00') }),
        // 23:00 on Apr 1 → Apr 1's business day
        makeTransaction({ id: 2, subtotal: 50, totalCost: 5, createdAt: new Date('2026-04-01T23:00:00') }),
        // 07:00 on Apr 2 → Apr 2's business day
        makeTransaction({ id: 3, subtotal: 20, totalCost: 2, createdAt: new Date('2026-04-02T07:00:00') }),
      ]);

      const result = await getMarginTrend('2026-04-01', '2026-04-02', { autoStartTime: '06:00' });

      expect(result).toHaveLength(2);
      const day1 = result.find(r => r.date === '2026-04-01')!;
      const day2 = result.find(r => r.date === '2026-04-02')!;
      expect(day1.transactionCount).toBe(2);
      expect(day1.revenue).toBe(150);
      expect(day2.transactionCount).toBe(1);
      expect(day2.revenue).toBe(20);
    });
  });

  // ========================================
  // aggregateHourlySales
  // ========================================
  describe('aggregateHourlySales', () => {
    const settings = { autoStartTime: '08:00' };

    // A1 PARITY: identical numbers to the old algorithm for plain transactions.
    it('PARITY: matches the pre-refactor aggregation on the same fixture', async () => {
      const transactions = [
        makeTransaction({ id: 1, createdAt: new Date('2026-04-10T09:30:00'), subtotal: 100, tax: 22, tip: 5, total: 127 }),
        makeTransaction({ id: 2, createdAt: new Date('2026-04-10T09:45:00'), subtotal: 50, tax: 11, tip: 0, total: 61 }),
        makeTransaction({ id: 3, createdAt: new Date('2026-04-10T23:10:00'), subtotal: 80, tax: 17.6, tip: 2, total: 99.6 }),
        makeTransaction({ id: 4, createdAt: new Date('2026-04-11T01:00:00'), subtotal: 30, tax: 6.6, tip: 0, total: 36.6 }),
      ];
      mockPrisma.transaction.findMany.mockResolvedValue(transactions);

      const result = await aggregateHourlySales('2026-04-10', settings);
      const legacy = oldHourlySales(transactions, settings);

      expect(result.hourlyData).toEqual(legacy.hourlyData);
      expect(result.summary.totalSales).toBe(legacy.summary.totalSales);
      expect(result.summary.totalTransactions).toBe(legacy.summary.totalTransactions);
      // averageHourly is intentionally different (A4) — compare bucket math only
      const legacyDailyAvg = legacy.summary.averageHourly;
      expect(result.summary.totalSales / 24).toBeCloseTo(legacyDailyAvg, 2);
    });

    // A1: slim projection — hourly fetch must not request relations.
    it('A1: uses a slim projection (createdAt/subtotal/tax/tip/total only)', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);

      await aggregateHourlySales('2026-04-10', settings);

      expect(mockPrisma.transaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: { createdAt: true, subtotal: true, tax: true, tip: true, total: true },
        })
      );
    });

    // A4: revenue basis is the STORED total — complimentary transactions keep
    // their stored values (no pre-discount special-casing).
    it('A4: uses the stored total for complimentary transactions (no special case)', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([
        makeTransaction({ id: 1, status: 'complimentary', discount: 50, subtotal: 100, tax: 22, tip: 0, total: 0 }),
      ]);

      const result = await aggregateHourlySales('2026-04-10', settings);

      expect(result.summary.totalSales).toBe(0); // stored total, not subtotal+tax+tip
      expect(result.summary.totalTransactions).toBe(1);
    });

    // A4: averageHourly divides by hours elapsed in the business day when it
    // is today (12:00 local with an 00:00 business-day start → 12h elapsed).
    it('A4: divides averageHourly by hours elapsed so far for the current day', async () => {
      const now = new Date('2026-06-15T12:00:00'); // local noon
      const spy = jest.spyOn(Date, 'now').mockReturnValue(now.getTime());
      try {
        mockPrisma.transaction.findMany.mockResolvedValue([
          makeTransaction({ id: 1, createdAt: new Date('2026-06-15T09:00:00'), total: 120 }),
          makeTransaction({ id: 2, createdAt: new Date('2026-06-15T10:00:00'), total: 120 }),
        ]);

        const result = await aggregateHourlySales('2026-06-15', { autoStartTime: '00:00' });

        expect(result.summary.totalSales).toBe(240);
        expect(result.summary.averageHourly).toBe(20); // 240 / 12 elapsed hours, not 240 / 24
      } finally {
        spy.mockRestore();
      }
    });

    it('A4: divides averageHourly by 24 for past days', async () => {
      const now = new Date('2026-06-15T12:00:00');
      const spy = jest.spyOn(Date, 'now').mockReturnValue(now.getTime());
      try {
        mockPrisma.transaction.findMany.mockResolvedValue([
          makeTransaction({ id: 1, createdAt: new Date('2026-01-10T09:00:00'), total: 240 }),
        ]);

        const result = await aggregateHourlySales('2026-01-10', { autoStartTime: '00:00' });

        expect(result.summary.averageHourly).toBe(10); // 240 / 24
      } finally {
        spy.mockRestore();
      }
    });
  });

  // ========================================
  // aggregateProductPerformance
  // ========================================
  describe('aggregateProductPerformance', () => {
    const catalog = [
      { id: 1, name: 'Espresso', categoryId: 1, category: { name: 'Coffee' } },
      { id: 2, name: 'Latte', categoryId: 1, category: { name: 'Coffee' } },
      { id: 3, name: 'Cola', categoryId: 2, category: { name: 'Soft Drinks' } },
    ];

    // A1 PARITY: identical per-product numbers to the old algorithm.
    it('PARITY: matches the pre-refactor aggregation on the same fixture', async () => {
      const transactions = [
        makeTransaction({
          id: 1,
          subtotal: 30,
          items: [
            { productId: 1, variantId: 1, quantity: 2, price: 5 },
            { productId: 3, variantId: 3, quantity: 1, price: 20 },
          ],
        }),
        makeTransaction({
          id: 2,
          subtotal: 25,
          items: [
            { productId: 1, variantId: 1, quantity: 3, price: 5 },
            { productId: 2, variantId: 2, quantity: 1, price: 10 },
          ],
        }),
      ];
      mockPrisma.transaction.findMany.mockResolvedValue(transactions);
      mockPrisma.product.findMany.mockResolvedValue(catalog);

      const result = await aggregateProductPerformance({
        startDate: '2026-04-01',
        endDate: '2026-04-10',
        sortBy: 'revenue',
        sortOrder: 'desc',
      });

      const legacy = oldProductPerformance(transactions, catalog, { sortBy: 'revenue', sortOrder: 'desc' });

      expect(result.products).toEqual(legacy);
      expect(result.summary.totalRevenue).toBe(roundMoney(legacy.reduce((s, p) => addMoney(s, p.totalRevenue), 0)));
    });

    // A4: transactionCount counts DISTINCT transactions, not line items — one
    // transaction with two lines of the same product counts once.
    it('A4: transactionCount is distinct transactions, not line items', async () => {
      const transactions = [
        makeTransaction({
          id: 7,
          subtotal: 30,
          items: [
            { productId: 1, variantId: 1, quantity: 1, price: 10 },
            { productId: 1, variantId: 1, quantity: 2, price: 10 },
          ],
        }),
        makeTransaction({
          id: 8,
          subtotal: 20,
          items: [
            { productId: 1, variantId: 1, quantity: 1, price: 10 },
          ],
        }),
      ];
      mockPrisma.transaction.findMany.mockResolvedValue(transactions);
      mockPrisma.product.findMany.mockResolvedValue(catalog);

      const result = await aggregateProductPerformance({ startDate: '2026-04-01', endDate: '2026-04-10' });

      const espresso = result.products.find(p => p.id === 1)!;
      expect(espresso.totalQuantity).toBe(4); // 1 + 2 + 1 across 3 lines
      expect(espresso.transactionCount).toBe(2); // tx 7 and tx 8 — NOT 3 lines
    });

    // A1: filters on Product are pushed into the Prisma where clause.
    it('A1: moves product/category filters into the where clause', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);
      mockPrisma.product.findMany.mockResolvedValue(catalog);

      await aggregateProductPerformance({ startDate: '2026-04-01', endDate: '2026-04-10', categoryId: 1 });
      const categoryWhere = mockPrisma.transaction.findMany.mock.calls[0][0].where;
      expect(categoryWhere.transactionItems).toEqual({ some: { productId: { in: [1, 2] } } });

      mockPrisma.transaction.findMany.mockClear();
      await aggregateProductPerformance({ startDate: '2026-04-01', endDate: '2026-04-10', productId: 3, categoryId: 1 });
      const combinedWhere = mockPrisma.transaction.findMany.mock.calls[0][0].where;
      expect(combinedWhere.transactionItems).toEqual({
        some: { AND: [{ productId: 3 }, { productId: { in: [1, 2] } }] },
      });
    });

    // A4: unified status filter
    it('A4: filters with status != voided', async () => {
      mockPrisma.transaction.findMany.mockResolvedValue([]);
      mockPrisma.product.findMany.mockResolvedValue([]);

      await aggregateProductPerformance({ startDate: '2026-04-01', endDate: '2026-04-10' });

      expect(mockPrisma.transaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { not: 'voided' } }),
        })
      );
    });
  });

  // ========================================
  // getProfitDashboard (A2 fetch-once)
  // ========================================
  describe('getProfitDashboard', () => {
    it('A2: makes exactly two transaction window fetches (current + comparison)', async () => {
      mockTxWindows(
        [makeTransaction({ id: 1, subtotal: 200, totalCost: 60, items: [{ productId: 1, variantId: 10, quantity: 2, price: 100 }] })],
        [makeTransaction({ id: 2, subtotal: 150, totalCost: 50 })],
      );
      mockPrisma.product.findMany.mockResolvedValue([
        { id: 1, categoryId: 1, category: { name: 'Coffee' } },
      ]);
      mockPrisma.productVariant.findMany.mockResolvedValue([
        { id: 10, productId: 1, name: 'Espresso', theoreticalCost: new Decimal(20), product: { name: 'Espresso', categoryId: 1, category: { name: 'Coffee' } } },
      ]);

      const result = await getProfitDashboard('2026-04-01', '2026-04-10');

      expect(mockPrisma.transaction.findMany).toHaveBeenCalledTimes(2);
      expect(mockPrisma.transaction.aggregate).not.toHaveBeenCalled();
      expect(result.summary.revenue).toBe(200);
      expect(result.comparison!.current.revenue).toBe(200);
      expect(result.comparison!.previous.revenue).toBe(150);
      expect(result.byCategory).toHaveLength(1);
      expect(result.byProduct).toHaveLength(1);
      expect(result.trend.length).toBeGreaterThan(0);
    });

    it('A2: dashboard numbers match the standalone endpoints on the same fixture', async () => {
      const currentRows = [
        makeTransaction({
          id: 1,
          subtotal: 200,
          totalCost: 60,
          items: [{ productId: 1, variantId: 10, quantity: 2, price: 100 }],
          createdAt: new Date('2026-04-05T12:00:00'),
        }),
      ];
      mockTxWindows(currentRows, [makeTransaction({ id: 2, subtotal: 150, totalCost: 50 })]);
      mockPrisma.product.findMany.mockResolvedValue([{ id: 1, categoryId: 1, category: { name: 'Coffee' } }]);
      mockPrisma.productVariant.findMany.mockResolvedValue([
        { id: 10, productId: 1, name: 'Espresso', theoreticalCost: new Decimal(20), product: { name: 'Espresso', categoryId: 1, category: { name: 'Coffee' } } },
      ]);

      const dashboard = await getProfitDashboard('2026-04-01', '2026-04-10');

      // summary from the shared fetch
      mockTxWindows(currentRows);
      const summary = await getProfitSummary('2026-04-01', '2026-04-10');
      expect(dashboard.summary).toEqual(summary);

      // category margin from the shared fetch
      mockPrisma.transaction.findMany.mockResolvedValueOnce(currentRows);
      const byCategory = await getMarginByCategory('2026-04-01', '2026-04-10');
      expect(dashboard.byCategory).toEqual(byCategory);

      // product margin from the shared fetch
      mockPrisma.transaction.findMany.mockResolvedValueOnce(currentRows);
      const byProduct = await getMarginByProduct('2026-04-01', '2026-04-10');
      expect(dashboard.byProduct).toEqual(byProduct);

      // trend from the shared fetch
      mockPrisma.transaction.findMany.mockResolvedValueOnce(currentRows);
      const trend = await getMarginTrend('2026-04-01', '2026-04-10');
      expect(dashboard.trend).toEqual(trend);
    });
  });
});
