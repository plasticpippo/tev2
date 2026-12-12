import express from 'express';
import { storagePathFor } from './services/pdfService';
import fs from 'fs/promises';
import path from 'path';
import { prisma } from './prisma';
import { db } from './db';
import { isAdminHost } from './services/tenantContext';
import { logError, logInfo } from './utils/logger';
import { productsRouter } from './handlers/products';
import { usersRouter, mapLegacyStaffLoginMode } from './handlers/users';
import { categoriesRouter } from './handlers/categories';
import { settingsRouter } from './handlers/settings';
import { transactionsRouter } from './handlers/transactions';
import { tabsRouter } from './handlers/tabs';
import { tableChecksRouter } from './handlers/tableChecks';
import { tillsRouter } from './handlers/tills';
import { stockItemsRouter } from './handlers/stockItems';
import { stockAdjustmentsRouter } from './handlers/stockAdjustments';
import { orderActivityLogsRouter } from './handlers/orderActivityLogs';
import { orderSessionsRouter } from './handlers/orderSessions';
import tablesRouter from './handlers/tables';
import roomsRouter from './handlers/rooms';
import { dailyClosingsRouter } from './handlers/dailyClosings';
import { consumptionReportsRouter } from './handlers/consumptionReports';
import { analyticsRouter } from './handlers/analytics';
import { layoutsRouter } from './handlers/layouts';
import { taxRatesRouter } from './handlers/taxRates';
import { customersRouter } from './handlers/customerHandler';
import { customerRateLimiter } from './middleware/rateLimiter';
import { authenticateToken } from './middleware/auth';
import { requireAdmin } from './middleware/authorization';
import { receiptsRouter } from './handlers/receiptHandler';
import { invoicesRouter } from './handlers/invoiceHandler';
import { costManagementRouter } from './handlers/costManagement';
import { backupRouter } from './handlers/backup';
// Starts the CLOUD_MODE-only retention sweep (module-level interval, unref'd).
import { stopErasureSweep } from './services/erasureSweep';
import { devicesRouter } from './handlers/devices';
import { platformRouter } from './handlers/platform';

export const router = express.Router();

router.use('/products', productsRouter);
router.use('/users', usersRouter);
router.use('/categories', categoriesRouter);
router.use('/settings', settingsRouter);
router.use('/transactions', transactionsRouter);
router.use('/tabs', tabsRouter);
router.use('/table-checks', tableChecksRouter);
router.use('/tills', tillsRouter);
router.use('/stock-items', stockItemsRouter);
router.use('/stock-adjustments', stockAdjustmentsRouter);
router.use('/order-activity-logs', orderActivityLogsRouter);
router.use('/order-sessions', orderSessionsRouter);
router.use('/tables', tablesRouter);
router.use('/rooms', roomsRouter);
router.use('/daily-closings', dailyClosingsRouter);
router.use('/consumption-reports', consumptionReportsRouter);
router.use('/analytics', analyticsRouter);
router.use('/layouts', layoutsRouter);
router.use('/tax-rates', taxRatesRouter);
router.use('/customers', customerRateLimiter, customersRouter);
router.use('/receipts', receiptsRouter);
router.use('/invoices', invoicesRouter);
router.use('/cost-management', costManagementRouter);
router.use('/backup', backupRouter);
router.use('/devices', devicesRouter);
// Platform console: tenant middleware only lets the admin host through here.
router.use('/platform', platformRouter);

router.get('/health', (req, res) => {
  res.status(200).json({ status: 'API is running', timestamp: new Date().toISOString() });
});

// Public tenant info — resolved by tenant middleware (bypasses auth, and is in
// its bypass list so unresolvable hosts still get a clean JSON response here).
router.get('/tenant-info', async (req, res) => {
  if (!req.tenant) {
    return res.status(404).json({ error: 'Unknown tenant' });
  }
  // staffLoginMode pre-auth: the login screen needs it before any token
  // exists. Raw prisma lookup keyed by tenantId — this route can run outside
  // the scoped-client paths, so don't rely on req-scoping here.
  let staffLoginMode: string = 'PASSWORD';
  try {
    const settings = await prisma.settings.findUnique({
      where: { tenantId: req.tenant.id },
      select: { staffLoginMode: true },
    });
    if (settings?.staffLoginMode) staffLoginMode = mapLegacyStaffLoginMode(settings.staffLoginMode);
  } catch (e) {
    // Mode is cosmetic for the login screen; default rather than 500.
    logError(e instanceof Error ? e : 'tenant-info settings lookup failed', {
      correlationId: (req as any).correlationId,
    });
  }
  // Pre-auth response is minimal by design (owner decision 2026-11-26: no
  // tenant-identifying data pre-auth) — only what the login screen and
  // BackupSettings strictly need. `name` is deliberately omitted.
  res.json({ slug: req.tenant.slug, staffLoginMode, cloudMode: process.env.CLOUD_MODE === '1' });
});

router.get('/health/pdfs', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const HEALTH_CHECK_MISSING_PDF_THRESHOLD = parseInt(
      process.env.HEALTH_CHECK_MISSING_PDF_THRESHOLD || '10',
      10
    );

    // Receipt/invoice PDFs live under the CALLER tenant's storage dir,
    // resolved exactly as pdfService's generators do (tenant-scoped).
    const checkStorage = async (
      model: 'receipt' | 'invoice',
      storagePath: string
    ) => {
      const count = model === 'receipt'
        ? await db.receipt.count({
            where: { status: 'issued', pdfPath: { not: null } },
          })
        : await db.invoice.count({
            where: { status: 'issued', pdfPath: { not: null } },
          });

      let pdfFileCount = 0;
      try {
        const files = await fs.readdir(storagePath);
        pdfFileCount = files.filter(f => f.endsWith('.pdf')).length;
      } catch {
        // Directory may not exist yet
      }

      const recent = model === 'receipt'
        ? await db.receipt.findMany({
            where: {
              status: 'issued',
              pdfPath: { not: null },
              issuedAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
            },
            select: { id: true, pdfPath: true },
            take: 100,
            orderBy: { issuedAt: 'desc' },
          })
        : await db.invoice.findMany({
            where: {
              status: 'issued',
              pdfPath: { not: null },
              issuedAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
            },
            select: { id: true, pdfPath: true },
            take: 100,
            orderBy: { issuedAt: 'desc' },
          });

      // Check file existence in parallel for better performance
      const fileChecks = recent.map(async (doc) => {
        if (!doc.pdfPath) return true;
        const fullPath = path.join(storagePath, doc.pdfPath);
        try {
          await fs.access(fullPath, fs.constants.R_OK);
          return true;
        } catch {
          return false;
        }
      });

      const checkResults = await Promise.all(fileChecks);
      const missingCount = checkResults.filter(result => !result).length;

      return { withPDF: count, pdfFileCount, missingCount };
    };

    const receiptsCheck = await checkStorage('receipt', storagePathFor('receipt'));
    const invoicesCheck = await checkStorage('invoice', storagePathFor('invoice'));

    const { receiptsWithPDF, pdfFileCount, missingPDFCount } = {
      receiptsWithPDF: receiptsCheck.withPDF,
      pdfFileCount: receiptsCheck.pdfFileCount,
      missingPDFCount: receiptsCheck.missingCount,
    };

    const health = {
      status: 'OK' as const,
      receiptsWithPDF,
      pdfFileCount,
      missingPDFCount,
      missingPDFPercentage: receiptsWithPDF > 0 ? (missingPDFCount / receiptsWithPDF * 100).toFixed(2) : 0,
      invoices: {
        invoicesWithPDF: invoicesCheck.withPDF,
        pdfFileCount: invoicesCheck.pdfFileCount,
        missingPDFCount: invoicesCheck.missingCount,
      },
      timestamp: new Date().toISOString(),
    };

    if (missingPDFCount > HEALTH_CHECK_MISSING_PDF_THRESHOLD) {
      logError('PDF health check: Too many missing PDF files', health as any);
    } else if (missingPDFCount > 0) {
      logInfo('PDF health check: Some PDF files missing', health);
    }

    res.json(health);
  } catch (error) {
    logError('PDF health check failed', error instanceof Error ? error : new Error(String(error)));
    res.status(500).json({ error: 'Health check failed' });
  }
});

// Version endpoint - returns application version information.
// In production, environment/nodeVersion are stripped: they fingerprint the
// runtime (useful to an attacker) with no operational value to clients.
router.get('/version', (req, res) => {
  // Version/build info is admin-console-only: from a tenant host it is pure
  // reconnaissance, so it 404s there like an unregistered route (F-04/F-10).
  if (!isAdminHost(req.headers.host)) {
    return res.status(404).json({ error: 'The requested resource was not found.' });
  }
  const isProduction = process.env.NODE_ENV === 'production';
  res.json({
    name: 'assopos-backend',
    version: process.env.APP_VERSION || 'unknown',
    buildDate: process.env.BUILD_DATE || 'unknown',
    ...(isProduction ? {} : {
      environment: process.env.NODE_ENV || 'development',
      nodeVersion: process.version,
    }),
    timestamp: new Date().toISOString()
  });
});

export default router;