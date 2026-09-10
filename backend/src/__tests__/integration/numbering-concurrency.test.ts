import { prisma } from '../../prisma';
import { generateNextReceiptNumber } from '../../services/receiptNumberService';
import { generateNextInvoiceNumber } from '../../services/invoiceNumberService';

/**
 * DB integration suite — requires a reachable MySQL per DATABASE_URL.
 * Skipped unless BACKEND_DB_INTEGRATION=1 (npm run test:integration).
 * WARNING: mutates the target database (settings counters). Never point
 * it at a database you care about.
 *
 * Proves the MySQL row-lock replacement (SELECT ... FOR UPDATE on the
 * settings row) preserves the pg advisory-lock guarantee: concurrent
 * number allocation never yields duplicates or lost increments.
 */
const dbIntegrationEnabled = process.env.BACKEND_DB_INTEGRATION === '1';
const describeDbIntegration = dbIntegrationEnabled ? describe : describe.skip;
if (!dbIntegrationEnabled) {
  // eslint-disable-next-line no-console
  console.warn(
    '[numbering-concurrency] Skipping DB integration suite. Run with BACKEND_DB_INTEGRATION=1 and a reachable MySQL.'
  );
}

async function resetCounters(): Promise<void> {
  // Settings singleton id=1 is a standing invariant of this app; upsert so the
  // suite also works against a fresh database
  await prisma.settings.upsert({
    where: { id: 1 },
    create: { id: 1, taxMode: 'VAT', autoStartTime: '00:00', receiptCurrentNumber: 0, invoiceCurrentNumber: 0 },
    update: {
      receiptCurrentNumber: 0,
      invoiceCurrentNumber: 0,
      receiptCurrentYear: null,
      invoiceCurrentYear: null,
    },
  });
}

describeDbIntegration('fiscal numbering concurrency (MySQL row locks)', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('issues unique sequential receipt numbers under 10 concurrent allocations', async () => {
    await resetCounters();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => generateNextReceiptNumber())
    );
    const unique = new Set(results);
    expect(unique.size).toBe(10);
    // Extract numeric part and assert the full 1..N sequence was produced
    const nums = results.map((n) => parseInt(n.replace(/\D/g, ''), 10)).sort((a, b) => a - b);
    expect(nums).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it('issues unique sequential invoice numbers under 10 concurrent allocations', async () => {
    await resetCounters();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => generateNextInvoiceNumber())
    );
    const unique = new Set(results);
    expect(unique.size).toBe(10);
    // Invoice numbers may embed the year (INV0001/2026): compare the numeric
    // part before the slash, which is the allocated sequence
    const nums = results
      .map((n) => parseInt(n.split('/')[0].replace(/\D/g, ''), 10))
      .sort((a, b) => a - b);
    expect(nums).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it('does not deadlock when receipt and invoice allocation interleave', async () => {
    await resetCounters();
    const mixed = await Promise.all([
      ...Array.from({ length: 5 }, () => generateNextReceiptNumber()),
      ...Array.from({ length: 5 }, () => generateNextInvoiceNumber()),
    ]);
    // Same settings row is FOR UPDATE locked by both services: all 10 must
    // complete without lock-wait timeout, receipt nums unique among receipts
    const receipts = mixed.slice(0, 5);
    expect(new Set(receipts).size).toBe(5);
  });
});
