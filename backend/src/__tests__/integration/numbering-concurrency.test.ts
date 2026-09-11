import { prisma } from '../../prisma';
import { generateNextReceiptNumber } from '../../services/receiptNumberService';
import { generateNextInvoiceNumber } from '../../services/invoiceNumberService';

/**
 * DB integration suite — requires a reachable MySQL per DATABASE_URL.
 * Skipped unless BACKEND_DB_INTEGRATION=1 (npm run test:integration).
 *
 * Multi-tenant: every allocation goes through the per-tenant Settings row
 * (SELECT ... FOR UPDATE on tenantId). Tenants 1 and 2 are provisioned by
 * resetCounters().
 */
const dbIntegrationEnabled = process.env.BACKEND_DB_INTEGRATION === '1';
const describeDbIntegration = dbIntegrationEnabled ? describe : describe.skip;

if (!dbIntegrationEnabled) {
  // eslint-disable-next-line no-console
  console.warn(
    '[numbering-concurrency] Skipping DB integration suite. Run with BACKEND_DB_INTEGRATION=1 and a reachable MySQL.'
  );
}

const TENANTS = [1, 2];

async function resetCounters(): Promise<void> {
  for (const tenantId of TENANTS) {
    await prisma.tenant.upsert({
      where: { id: tenantId },
      create: { id: tenantId, slug: `t${tenantId}`, name: `Tenant ${tenantId}` },
      update: {},
    });
    await prisma.settings.upsert({
      where: { tenantId },
      create: { tenantId, taxMode: 'VAT', autoStartTime: '00:00', receiptCurrentNumber: 0, invoiceCurrentNumber: 0 },
      update: {
        receiptCurrentNumber: 0,
        invoiceCurrentNumber: 0,
        receiptCurrentYear: null,
        invoiceCurrentYear: null,
      },
    });
  }
}

describeDbIntegration('fiscal numbering concurrency (MySQL row locks)', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('issues unique sequential receipt numbers under 10 concurrent allocations', async () => {
    await resetCounters();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => generateNextReceiptNumber(1))
    );
    const unique = new Set(results);
    expect(unique.size).toBe(10);
    // Extract numeric part and assert the full 1..N sequence was produced
    const nums = results.map((n) => parseInt(n.split('/')[0].replace(/\D/g, ''), 10)).sort((a, b) => a - b);
    expect(nums).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it('issues unique sequential invoice numbers under 10 concurrent allocations', async () => {
    await resetCounters();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => generateNextInvoiceNumber(1))
    );
    const unique = new Set(results);
    expect(unique.size).toBe(10);
    const nums = results.map((n) => parseInt(n.split('/')[0].replace(/\D/g, ''), 10)).sort((a, b) => a - b);
    expect(nums).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it('interleaves receipt and invoice numbering without interference', async () => {
    await resetCounters();
    const results = await Promise.all([
      ...Array.from({ length: 5 }, () => generateNextReceiptNumber(1)),
      ...Array.from({ length: 5 }, () => generateNextInvoiceNumber(1)),
    ]);
    const receiptNumbers = results.slice(0, 5).map((n) => parseInt(n.split('/')[0].replace(/\D/g, ''), 10)).sort((a, b) => a - b);
    const invoiceNumbers = results.slice(5).map((n) => parseInt(n.split('/')[0].replace(/\D/g, ''), 10)).sort((a, b) => a - b);
    expect(receiptNumbers).toEqual([1, 2, 3, 4, 5]);
    expect(invoiceNumbers).toEqual([1, 2, 3, 4, 5]);
  });

  it('two tenants numbering concurrently get independent gap-free sequences', async () => {
    await resetCounters();
    const [a, b] = await Promise.all([
      Promise.all(Array.from({ length: 10 }, () => generateNextReceiptNumber(1))),
      Promise.all(Array.from({ length: 10 }, () => generateNextReceiptNumber(2))),
    ]);
    const nums = (arr: string[]) => arr.map((n) => parseInt(n.split('/')[0].replace(/\D/g, ''), 10)).sort((x, y) => x - y);
    // Both tenants independently produce the full 1..10 sequence
    expect(nums(a)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(nums(b)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    // Counters advanced per tenant, not shared (20 total allocations, 10 each)
    const s1 = await prisma.settings.findUnique({ where: { tenantId: 1 } });
    const s2 = await prisma.settings.findUnique({ where: { tenantId: 2 } });
    expect(s1?.receiptCurrentNumber).toBe(10);
    expect(s2?.receiptCurrentNumber).toBe(10);
  });
});
