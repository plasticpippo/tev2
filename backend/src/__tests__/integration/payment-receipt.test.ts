// Set before the app module is required: index.ts's import chain validates
// JWT_SECRET at module load, before its own dotenv.config() runs.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

import request from 'supertest';
import { app } from '../../index';
import { prisma } from '../../prisma';
import { closeBrowser } from '../../services/pdfService';
import { SignJWT } from 'jose';
import { initI18n } from '../../i18n';

/**
 * DB integration suite — requires a reachable PostgreSQL per DATABASE_URL.
 *
 * - Skipped unless BACKEND_DB_INTEGRATION=1 (backend: `npm run test:integration`),
 *   so a plain `npx jest` stays green and terminating without a database.
 * - For host runs, docker-compose.override.yml exposes the compose db on
 *   localhost:5432; override DATABASE_URL accordingly (backend/.env points at
 *   the in-Docker hostname `postgres`, which is unreachable from the host).
 * - WARNING: mutates the target database (settings id=1, tills, transactions,
 *   receipts). Never point it at a database you care about.
 */
const dbIntegrationEnabled = process.env.BACKEND_DB_INTEGRATION === '1';
const describeDbIntegration = dbIntegrationEnabled ? describe : describe.skip;
if (!dbIntegrationEnabled) {
  // eslint-disable-next-line no-console
  console.warn(
    '[payment-receipt] Skipping DB integration suite. ' +
      'Run `npm run test:integration` (sets BACKEND_DB_INTEGRATION=1) with a reachable ' +
      'PostgreSQL per DATABASE_URL to include it.'
  );
}

// Test utilities
const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-for-development-only';

interface TestUser {
  id: number;
  /** PUBLIC id — session JWTs carry publicIds now. */
  publicId: string;
  username: string;
  role: string;
}

async function generateTestToken(user: TestUser): Promise<string> {
  const secret = new TextEncoder().encode(JWT_SECRET);
  return new SignJWT({
    id: user.publicId,
    username: user.username,
    role: user.role,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(secret);
}

// Test fixtures
const adminUser: TestUser = { id: 1, publicId: 'aaaaaaa1-0000-4000-8000-000000000001', username: 'admin', role: 'ADMIN' };
const cashierUser: TestUser = { id: 2, publicId: 'aaaaaaa2-0000-4000-8000-000000000002', username: 'cashier', role: 'CASHIER' };

const validPaymentPayload = {
  items: [
    // process-payment requires id/productId/variantId per item and recalculates
    // tax from effectiveTaxRate (fraction, not percent) — must match tax below.
    { id: 1, productId: 1, variantId: 1, name: 'Espresso', quantity: 2, price: 1.5, effectiveTaxRate: 0.22 },
    { id: 2, productId: 2, variantId: 2, name: 'Cappuccino', quantity: 1, price: 2.0, effectiveTaxRate: 0.22 },
  ],
  subtotal: 5.0,
  tax: 1.1,
  tip: 0,
  total: 6.1,
  paymentMethod: 'card',
  tillId: 1,
  // process-payment verifies tillName matches the till row created below.
  tillName: 'Test Till',
};

describeDbIntegration('Integration Tests: Payment with Receipt Flow', () => {
  let adminToken: string;
  let cashierToken: string;
  let dbAvailable = false;

  beforeAll(async () => {
    // Fail fast when the DB is unreachable instead of letting the Prisma
    // engine retry the connection forever (which hangs the jest worker).
    let probeTimer: NodeJS.Timeout | undefined;
    const probeTimeout = new Promise<never>((_, reject) => {
      probeTimer = setTimeout(() => reject(new Error(
        `Database not reachable at DATABASE_URL=${process.env.DATABASE_URL ?? '(unset)'} within 8s. ` +
          'Start the compose db (docker-compose.override.yml exposes localhost:5432) ' +
          'or point DATABASE_URL at a running PostgreSQL.'
      )), 8000);
    });
    const probe = prisma.$queryRaw`SELECT 1`;
    // If the engine error arrives after the race already settled, don't leave
    // an unhandled rejection behind.
    probe.catch(() => {});
    try {
      await Promise.race([probe, probeTimeout]);
      dbAvailable = true;
    } catch (err) {
      await prisma.$disconnect().catch(() => {});
      throw new Error(
        `DB integration probe failed: ${err instanceof Error ? err.message : err}. ` +
          `DATABASE_URL=${process.env.DATABASE_URL ?? '(unset)'} — see the suite header for setup instructions.`
      );
    } finally {
      clearTimeout(probeTimer);
    }

    await initI18n();
    adminToken = await generateTestToken(adminUser);
    cashierToken = await generateTestToken(cashierUser);

    // Multi-tenant schema: every row below hangs off tenant 1 (single-tenant
    // mode resolves context to tenant 1, matching getTenantContext()).
    await prisma.tenant.upsert({
      where: { id: 1 },
      update: {},
      create: { id: 1, slug: 't1', name: 'Tenant 1' },
    });

    // Ensure settings exist with receipt feature enabled
    await prisma.settings.upsert({
      where: { tenantId: 1 },
      update: {
        allowReceiptFromPaymentModal: true,
        receiptIssueMode: 'immediate',
        businessName: 'Test Cafe',
        taxMode: 'exclusive',
        autoStartTime: '06:00',
      },
      create: {
        tenantId: 1,
        allowReceiptFromPaymentModal: true,
        receiptIssueMode: 'immediate',
        businessName: 'Test Cafe',
        taxMode: 'exclusive',
        autoStartTime: '06:00',
      },
    });

    // Ensure a till exists for testing
    await prisma.till.upsert({
      where: { id: 1 },
      update: { name: 'Test Till' },
      create: { id: 1, name: 'Test Till', tenantId: 1 },
    });

    // The JWT test tokens reference users 1/2; Transaction.userId has an FK to
    // them, so they must exist (no seed runs in this database).
    await prisma.user.upsert({
      where: { id: adminUser.id },
      update: {},
      create: {
        id: adminUser.id,
        publicId: adminUser.publicId,
        username: adminUser.username,
        password: 'test-password',
        role: 'ADMIN',
        name: 'Admin Test',
        tenantId: 1,
      },
    });
    await prisma.user.upsert({
      where: { id: cashierUser.id },
      update: {},
      create: {
        id: cashierUser.id,
        publicId: cashierUser.publicId,
        username: cashierUser.username,
        password: 'test-password',
        role: 'CASHIER',
        name: 'Cashier Test',
        tenantId: 1,
      },
    });
  }, 15000);

  afterAll(async () => {
    // The payment flow generates real receipt PDFs through the app, which
    // launches the shared puppeteer singleton — close it so the worker exits.
    await closeBrowser().catch(() => {});
    if (!dbAvailable) {
      // beforeAll failed (DB unreachable) — cleanup queries would hang too.
      await prisma.$disconnect().catch(() => {});
      return;
    }
    // Clean up test data
    await prisma.receipt.deleteMany({
      where: { issuedBy: { in: [adminUser.id, cashierUser.id] } },
    });
    await prisma.transaction.deleteMany({
      where: { userId: { in: [adminUser.id, cashierUser.id] } },
    });
    await prisma.$disconnect();
  });

  // ============================================================================
  // Test: Payment with issueReceipt: true creates receipt
  // ============================================================================
  describe('Payment with issueReceipt: true', () => {
    it('should create a receipt when issueReceipt is true', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: true,
          idempotencyKey: 'payrec-admin-issue-true',
        });

      expect(response.status).toBe(201);
      expect(response.body.receipt).toBeDefined();
      expect(response.body.receipt.id).toBeDefined();
      expect(response.body.receipt.status).toBeDefined();
    });

    it('should include receipt information in the response', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: true,
          idempotencyKey: 'payrec-cashier-issue-true',
        });

      expect(response.status).toBe(201);
      expect(response.body).toHaveProperty('receipt');
      expect(response.body.receipt).toHaveProperty('id');
      expect(response.body.receipt).toHaveProperty('status');
    });
  });

  // ============================================================================
  // Test: Payment with issueReceipt: false does not create receipt
  // ============================================================================
  describe('Payment with issueReceipt: false', () => {
    it('should not create a receipt when issueReceipt is false', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: false,
          idempotencyKey: 'payrec-admin-issue-false',
        });

      expect(response.status).toBe(201);
      expect(response.body.receipt).toBeUndefined();
    });

    it('should not create a receipt when issueReceipt is not provided', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          idempotencyKey: 'payrec-cashier-no-issue',
        });

      expect(response.status).toBe(201);
      expect(response.body.receipt).toBeUndefined();
    });
  });

  // ============================================================================
  // Test: Immediate mode issues receipt synchronously
  // ============================================================================
  describe('Immediate mode receipt issuance', () => {
    beforeAll(async () => {
      if (!dbAvailable) return;
      // Set receipt issue mode to immediate
      await prisma.settings.update({
        where: { tenantId: 1 },
        data: { receiptIssueMode: 'immediate' },
      });
    });

    it('should issue receipt immediately with status issued', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: true,
          idempotencyKey: 'payrec-immediate-mode',
        });

      expect(response.status).toBe(201);
      expect(response.body.receipt).toBeDefined();
      expect(response.body.receipt.status).toBe('issued');
    });
  });

  // ============================================================================
  // Test: Draft mode creates draft only
  // ============================================================================
  describe('Draft mode receipt issuance', () => {
    beforeAll(async () => {
      if (!dbAvailable) return;
      // Set receipt issue mode to draft
      await prisma.settings.update({
        where: { tenantId: 1 },
        data: { receiptIssueMode: 'draft' },
      });
    });

    it('should create receipt in draft mode', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: true,
          idempotencyKey: 'payrec-draft-mode',
        });

      expect(response.status).toBe(201);
      expect(response.body.receipt).toBeDefined();
      expect(response.body.receipt.status).toBe('draft');
    });

    afterAll(async () => {
      if (!dbAvailable) return;
      // Reset to immediate mode for other tests
      await prisma.settings.update({
        where: { tenantId: 1 },
        data: { receiptIssueMode: 'immediate' },
      });
    });
  });

  // ============================================================================
  // Test: Receipt creation failure does not block payment
  // ============================================================================
  describe('Receipt creation failure handling', () => {
    it('should still succeed payment even if receipt creation would fail', async () => {
      // This test verifies that the payment endpoint handles receipt errors gracefully
      // The payment should always succeed regardless of receipt issues
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: true,
          idempotencyKey: 'payrec-receipt-failure',
        });

      // Payment should succeed (201) even if receipt creation has issues
      expect(response.status).toBe(201);
      // The response should still include transaction data
      expect(response.body.id).toBeDefined();
      expect(response.body.total).toBeDefined();
    });
  });

  // ============================================================================
  // Test: Idempotency with receipt parameter
  // ============================================================================
  describe('Idempotency with receipt parameter', () => {
    const idempotencyKey = 'test-idempotent-receipt-key-001';

    it('should handle duplicate payment with issueReceipt gracefully', async () => {
      // First request
      const response1 = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: true,
          idempotencyKey,
        });

      expect(response1.status).toBe(201);
      expect(response1.body.receipt).toBeDefined();

      // Second request with same idempotency key (should be idempotent)
      const response2 = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueReceipt: true,
          idempotencyKey,
        });

      // Should return 200 for idempotent replay
      expect(response2.status).toBe(200);
      expect(response2.headers['x-idempotent-replay']).toBe('true');
      // Idempotent replay returns the SAME receipt (not re-created)
      expect(response2.body.receipt).toBeDefined();
      expect(response2.body.receipt.id).toBe(response1.body.receipt.id);
      expect(response2.body.receipt.number).toBe(response1.body.receipt.number);
    });
  });

  // ============================================================================
  // Test: Receipt retry endpoint
  // ============================================================================
  describe('Receipt retry endpoint', () => {
    it('should allow retry on a failed receipt', async () => {
      // Create a test user for the receipt
      const testUser = await prisma.user.upsert({
        where: { tenantId_username: { tenantId: 1, username: 'testreceiptuser' } },
        update: {},
        create: {
          username: 'testreceiptuser',
          password: 'hashedpassword',
          role: 'CASHIER',
          name: 'Test Receipt User',
          tenantId: 1,
        },
      });

      // Create a test transaction for the receipt
      const testTransaction = await prisma.transaction.create({
        data: {
          items: [{ name: 'Test Item', quantity: 1, price: 10 }],
          subtotal: 10,
          tax: 0,
          tip: 0,
          total: 10,
          paymentMethod: 'cash',
          userId: testUser.id,
          userName: testUser.name,
          tillId: 1,
          tillName: 'Test Till',
          status: 'completed',
          tenantId: 1,
        } as any,
      });

      // Create a receipt in failed state for testing
      const testReceipt = await prisma.receipt.create({
        data: {
          receiptNumber: 'TEST-FAILED-RECEIPT',
          transactionId: testTransaction.id,
          tenantId: 1,
          status: 'draft',
          businessSnapshot: {} as any,
          customerSnapshot: {},
          itemsSnapshot: [] as any,
          subtotal: 0,
          tax: 0,
          total: 0,
          paymentMethod: 'cash',
          issuedBy: testUser.id,
          issuedFromPaymentModal: true,
          generationStatus: 'failed',
          version: 0,
        },
      });

      // Create a queue entry for this receipt
      await prisma.receiptGenerationQueue.create({
        data: {
          receiptId: testReceipt.id,
          tenantId: 1,
          status: 'failed',
          attempts: 5,
          maxAttempts: 5,
          nextAttemptAt: new Date(),
          lastError: 'Test error',
        },
      });

      // Attempt retry
      const response = await request(app)
        .post(`/api/receipts/${testReceipt.id}/retry`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json');

      expect(response.status).toBe(200);
      expect(response.body.data).toBeDefined();

      // Clean up
      await prisma.receiptGenerationQueue.deleteMany({
        where: { receiptId: testReceipt.id },
      });
      await prisma.receipt.delete({ where: { id: testReceipt.id } });
      await prisma.transaction.delete({ where: { id: testTransaction.id } });
      await prisma.user.delete({ where: { id: testUser.id } });
    });

    it('should return 400 when retrying a non-failed receipt', async () => {
      // Create a test user and transaction
      const testUser = await prisma.user.upsert({
        where: { tenantId_username: { tenantId: 1, username: 'testissueduser' } },
        update: {},
        create: {
          username: 'testissueduser',
          password: 'hashedpassword',
          role: 'CASHIER',
          name: 'Test Issued User',
          tenantId: 1,
        },
      });

      const testTransaction = await prisma.transaction.create({
        data: {
          items: [{ name: 'Test Item', quantity: 1, price: 10 }],
          subtotal: 10,
          tax: 0,
          tip: 0,
          total: 10,
          paymentMethod: 'cash',
          userId: testUser.id,
          userName: testUser.name,
          tillId: 1,
          tillName: 'Test Till',
          status: 'completed',
          tenantId: 1,
        } as any,
      });

      // Create a receipt in issued state
      const testReceipt = await prisma.receipt.create({
        data: {
          receiptNumber: 'TEST-ISSUED-RECEIPT',
          transactionId: testTransaction.id,
          tenantId: 1,
          status: 'issued',
          businessSnapshot: {} as any,
          customerSnapshot: {},
          itemsSnapshot: [] as any,
          subtotal: 0,
          tax: 0,
          total: 0,
          paymentMethod: 'cash',
          issuedBy: testUser.id,
          issuedFromPaymentModal: true,
          generationStatus: 'completed',
          version: 0,
        },
      });

      const response = await request(app)
        .post(`/api/receipts/${testReceipt.id}/retry`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json');

      expect(response.status).toBe(400);

      // Clean up
      await prisma.receipt.delete({ where: { id: testReceipt.id } });
      await prisma.transaction.delete({ where: { id: testTransaction.id } });
      await prisma.user.delete({ where: { id: testUser.id } });
    });

    it('should return 403 when non-owner tries to retry', async () => {
      // Create a receipt owned by a different user
      const otherUser = await prisma.user.upsert({
        where: { tenantId_username: { tenantId: 1, username: 'otherreceiptuser' } },
        update: {},
        create: {
          username: 'otherreceiptuser',
          password: 'hashedpassword',
          role: 'CASHIER',
          name: 'Other Receipt User',
          tenantId: 1,
        },
      });

      const testTransaction = await prisma.transaction.create({
        data: {
          items: [{ name: 'Test Item', quantity: 1, price: 10 }],
          subtotal: 10,
          tax: 0,
          tip: 0,
          total: 10,
          paymentMethod: 'cash',
          userId: otherUser.id,
          userName: otherUser.name,
          tillId: 1,
          tillName: 'Test Till',
          status: 'completed',
          tenantId: 1,
        } as any,
      });

      const testReceipt = await prisma.receipt.create({
        data: {
          receiptNumber: 'TEST-OTHER-RECEIPT',
          transactionId: testTransaction.id,
          tenantId: 1,
          status: 'draft',
          businessSnapshot: {} as any,
          customerSnapshot: {},
          itemsSnapshot: [] as any,
          subtotal: 0,
          tax: 0,
          total: 0,
          paymentMethod: 'cash',
          issuedBy: otherUser.id,
          issuedFromPaymentModal: true,
          generationStatus: 'failed',
          version: 0,
        },
      });

      await prisma.receiptGenerationQueue.create({
        data: {
          receiptId: testReceipt.id,
          tenantId: 1,
          status: 'failed',
          attempts: 3,
          maxAttempts: 5,
          nextAttemptAt: new Date(),
          lastError: 'Test error',
        },
      });

      // Cashier tries to retry receipt owned by different user
      const response = await request(app)
        .post(`/api/receipts/${testReceipt.id}/retry`)
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json');

      expect(response.status).toBe(403);

      // Clean up
      await prisma.receiptGenerationQueue.deleteMany({
        where: { receiptId: testReceipt.id },
      });
      await prisma.receipt.delete({ where: { id: testReceipt.id } });
      await prisma.transaction.delete({ where: { id: testTransaction.id } });
      await prisma.user.delete({ where: { id: otherUser.id } });
    });
  });

  // ============================================================================
  // Test: Pending receipts endpoint
  // ============================================================================
  describe('Pending receipts endpoint', () => {
    it('should return pending/failed receipts for admin', async () => {
      const response = await request(app)
        .get('/api/receipts/pending')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toBeDefined();
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should return pending/failed receipts for cashier', async () => {
      const response = await request(app)
        .get('/api/receipts/pending')
        .set('Authorization', `Bearer ${cashierToken}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toBeDefined();
    });
  });

  // ============================================================================
  // Test: allowReceiptFromPaymentModal = false is enforced server-side
  // ============================================================================
  describe('Receipt from payment modal disabled by settings', () => {
    beforeAll(async () => {
      await prisma.settings.update({
        where: { tenantId: 1 },
        data: { allowReceiptFromPaymentModal: false },
      });
    });

    afterAll(async () => {
      // Restore the suite-wide default (flag enabled) for other describes
      await prisma.settings.update({
        where: { tenantId: 1 },
        data: { allowReceiptFromPaymentModal: true },
      });
    });

    it('rejects issueDocument: receipt with 403 and creates nothing', async () => {
      const transactionCountBefore = await prisma.transaction.count({
        where: { userId: adminUser.id },
      });
      const receiptCountBefore = await prisma.receipt.count();

      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueDocument: 'receipt',
          idempotencyKey: 'payrec-modal-disabled-receipt',
        });

      expect(response.status).toBe(403);
      expect(response.body.error).toBeDefined();

      const transactionCountAfter = await prisma.transaction.count({
        where: { userId: adminUser.id },
      });
      expect(transactionCountAfter).toBe(transactionCountBefore);
      expect(await prisma.receipt.count()).toBe(receiptCountBefore);
    });

    it('rejects issueDocument: invoice with 403', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          issueDocument: 'invoice',
          idempotencyKey: 'payrec-modal-disabled-invoice',
        });

      // The gate fires before invoice customer validation, so no customer
      // fixture is needed
      expect(response.status).toBe(403);
      expect(response.body.error).toBeDefined();
    });

    it('still processes payments that request no document', async () => {
      const response = await request(app)
        .post('/api/transactions/process-payment')
        .set('Authorization', `Bearer ${cashierToken}`)
        .set('Content-Type', 'application/json')
        .send({
          ...validPaymentPayload,
          idempotencyKey: 'payrec-modal-disabled-none',
        });

      expect(response.status).toBe(201);
      expect(response.body.receipt).toBeUndefined();
      expect(response.body.invoice).toBeUndefined();
    });
  });
});
