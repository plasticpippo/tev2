import { Router, Request, Response } from 'express';
import { z } from 'zod';
import fs from 'fs/promises';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin, isAdminRole, requireRole } from '../middleware/authorization';
import { logError } from '../utils/logger';
import { sanitizeFilename } from '../utils/sanitization';
import * as invoiceService from '../services/invoiceService';
import { resetInvoiceQueueForRetry } from '../services/invoiceQueueService';
import { regenerateInvoicePdf } from '../services/invoiceService';
import { getPDFPath, savePDFToStorage } from '../services/pdfService';
import { prepareInvoiceTemplateData, generateInvoicePDF } from '../services/invoiceTemplateService';

export const invoicesRouter = Router();

const createInvoiceSchema = z.object({
  transactionId: z.number().int().positive(),
  customerId: z.number().int().positive().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  internalNotes: z.string().max(2000).nullable().optional(),
});

const updateInvoiceSchema = z.object({
  customerId: z.number().int().positive().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  internalNotes: z.string().max(2000).nullable().optional(),
});

const issueInvoiceSchema = z.object({
  customerId: z.number().int().positive().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

const voidInvoiceSchema = z.object({
  reason: z.string().min(1).max(500),
});

function parseOptionalDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === '') {
    return null;
  }
  const parsed = new Date(value);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function parseIdParam(value: string | undefined): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const INVOICE_STATUSES = ['draft', 'issuing', 'issued', 'voided'];
const GENERATION_STATUSES = ['pending', 'processing', 'completed', 'failed'];
const MAX_PAGE_SIZE = 100;

// POST /api/invoices - Create draft invoice from a transaction (Admin or Cashier)
invoicesRouter.post('/', authenticateToken, requireRole(['ADMIN', 'CASHIER']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    const parsed = createInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const { transactionId, customerId, dueDate, notes, internalNotes } = parsed.data;

    const invoice = await invoiceService.createInvoiceFromTransaction(transactionId, userId, {
      customerId: customerId ?? null,
      dueDate: parseOptionalDate(dueDate) ?? null,
      notes: notes ?? null,
      internalNotes: internalNotes ?? null,
    });

    res.status(201).json({ data: invoice });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('not found')) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }
    if (message.includes('already exists')) {
      if (message.startsWith('Receipt')) {
        return res.status(409).json({ error: t('invoices.receiptAlreadyExists') });
      }
      return res.status(409).json({ error: t('invoices.alreadyExists') });
    }
    logError(error instanceof Error ? error : 'Error creating invoice', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.createFailed') });
  }
});

// GET /api/invoices - List invoices with filters + pagination
invoicesRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const {
      invoiceNumber,
      transactionId,
      customerId,
      status,
      generationStatus,
      issuedAtFrom,
      issuedAtTo,
      createdAtFrom,
      createdAtTo,
      page = '1',
      limit = '20',
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = req.query;

    const statusArray = status
      ? String(status)
          .split(',')
          .map((s) => s.trim())
      : undefined;

    if (statusArray?.some((s) => !INVOICE_STATUSES.includes(s))) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const generationStatusArray = generationStatus
      ? String(generationStatus)
          .split(',')
          .map((s) => s.trim())
      : undefined;

    if (generationStatusArray?.some((s) => !GENERATION_STATUSES.includes(s))) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const parsedTransactionId = transactionId !== undefined ? Number(transactionId) : undefined;
    if (parsedTransactionId !== undefined && (!Number.isInteger(parsedTransactionId) || parsedTransactionId <= 0)) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const parsedCustomerId = customerId !== undefined ? Number(customerId) : undefined;
    if (parsedCustomerId !== undefined && (!Number.isInteger(parsedCustomerId) || parsedCustomerId <= 0)) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const dateFilters: Record<string, Date> = {};
    for (const [name, raw] of Object.entries({ issuedAtFrom, issuedAtTo, createdAtFrom, createdAtTo })) {
      if (raw === undefined) continue;
      const parsed = new Date(String(raw));
      if (isNaN(parsed.getTime())) {
        return res.status(400).json({ error: t('invoices.invalidInput') });
      }
      dateFilters[name] = parsed;
    }

    const result = await invoiceService.listInvoices(
      {
        ...(invoiceNumber && { invoiceNumber: String(invoiceNumber) }),
        ...(parsedTransactionId && { transactionId: parsedTransactionId }),
        ...(parsedCustomerId && { customerId: parsedCustomerId }),
        ...(statusArray && { status: statusArray as any }),
        ...(generationStatusArray && { generationStatus: generationStatusArray as any }),
        ...(dateFilters.issuedAtFrom && { issuedAtFrom: dateFilters.issuedAtFrom }),
        ...(dateFilters.issuedAtTo && { issuedAtTo: dateFilters.issuedAtTo }),
        ...(dateFilters.createdAtFrom && { createdAtFrom: dateFilters.createdAtFrom }),
        ...(dateFilters.createdAtTo && { createdAtTo: dateFilters.createdAtTo }),
      },
      {
        page: parseInt(String(page), 10) || 1,
        limit: Math.min(parseInt(String(limit), 10) || 20, MAX_PAGE_SIZE),
        sortBy: ['invoiceNumber', 'createdAt', 'issuedAt', 'total', 'status'].includes(String(sortBy))
          ? (String(sortBy) as any)
          : 'createdAt',
        sortOrder: sortOrder === 'asc' ? 'asc' : 'desc',
      }
    );

    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching invoices', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.fetchFailed') });
  }
});

// GET /api/invoices/transaction/:transactionId - Get invoice for a transaction
invoicesRouter.get('/transaction/:transactionId', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const transactionId = parseIdParam(req.params.transactionId);
    if (!transactionId) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const invoice = await invoiceService.getInvoiceByTransactionId(transactionId);

    if (!invoice) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }

    res.json({ data: invoice });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching invoice by transaction', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.fetchFailed') });
  }
});

// GET /api/invoices/:id - Get invoice by id
invoicesRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const invoice = await invoiceService.getInvoiceById(id);

    if (!invoice) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }

    res.json({ data: invoice });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching invoice', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.fetchFailed') });
  }
});

// PUT /api/invoices/:id - Update draft invoice
invoicesRouter.put('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const parsed = updateInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const { customerId, dueDate, notes, internalNotes } = parsed.data;

    const invoice = await invoiceService.updateDraftInvoice(id, {
      ...(customerId !== undefined && { customerId }),
      ...(dueDate !== undefined && { dueDate: parseOptionalDate(dueDate) }),
      ...(notes !== undefined && { notes }),
      ...(internalNotes !== undefined && { internalNotes }),
    });

    res.json({ data: invoice });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('not found')) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }
    if (message.includes('Only draft')) {
      return res.status(400).json({ error: t('invoices.onlyDraftCanBeUpdated') });
    }
    logError(error instanceof Error ? error : 'Error updating invoice', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.updateFailed') });
  }
});

// POST /api/invoices/:id/issue - Issue a draft invoice (Admin or Cashier)
invoicesRouter.post('/:id/issue', authenticateToken, requireRole(['ADMIN', 'CASHIER']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    const parsed = issueInvoiceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }

    const { customerId, dueDate, notes } = parsed.data;

    const invoice = await invoiceService.issueInvoice(id, userId, {
      customerId: customerId ?? undefined,
      dueDate: parseOptionalDate(dueDate),
      notes: notes ?? undefined,
    });

    res.json({ data: invoice });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('not found')) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }
    if (message.includes('Only draft')) {
      return res.status(400).json({ error: t('invoices.onlyDraftCanBeIssued') });
    }
    logError(error instanceof Error ? error : 'Error issuing invoice', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.issueFailed') });
  }
});

// POST /api/invoices/:id/void - Void an issued invoice (Admin only)
invoicesRouter.post('/:id/void', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    const parsed = voidInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: t('invoices.voidReasonRequired') });
    }

    const invoice = await invoiceService.voidInvoice(id, userId, parsed.data);

    res.json({ data: invoice });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('not found')) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }
    if (message.includes('Only issued')) {
      return res.status(400).json({ error: t('invoices.onlyIssuedCanBeVoided') });
    }
    if (message.includes('reason is required')) {
      return res.status(400).json({ error: t('invoices.voidReasonRequired') });
    }
    logError(error instanceof Error ? error : 'Error voiding invoice', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.voidFailed') });
  }
});

// GET /api/invoices/:id/pdf - Serve invoice PDF (regenerates on the fly when missing)
invoicesRouter.get('/:id/pdf', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const invoice = await invoiceService.getInvoiceById(id);

    if (!invoice) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }

    if (invoice.status === 'voided') {
      return res.status(400).json({ error: t('invoices.cannotViewVoidedPdf') });
    }

    if (invoice.pdfPath) {
      const filePath = await getPDFPath(invoice.pdfPath, 'invoice');

      try {
        await fs.access(filePath);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${sanitizeFilename(invoice.invoiceNumber)}.pdf"`);
        const fileBuffer = await fs.readFile(filePath);
        return res.send(fileBuffer);
      } catch {
        // File doesn't exist, fall through to regenerate
      }
    }

    const templateData = prepareInvoiceTemplateData(invoice);
    const pdfResult = await generateInvoicePDF(templateData);
    await savePDFToStorage(pdfResult.buffer, pdfResult.filename, 'invoice');
    await invoiceService.updateInvoicePdfPath(id, pdfResult.filename, pdfResult.generatedAt);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeFilename(invoice.invoiceNumber)}.pdf"`);
    return res.send(pdfResult.buffer);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error retrieving invoice PDF', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.pdfRetrieveFailed') });
  }
});

// GET /api/invoices/:id/download - Download invoice PDF
invoicesRouter.get('/:id/download', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const invoice = await invoiceService.getInvoiceById(id);

    if (!invoice) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }

    if (!invoice.pdfPath) {
      return res.status(404).json({ error: t('invoices.pdfNotGenerated') });
    }

    const filePath = await getPDFPath(invoice.pdfPath, 'invoice');

    try {
      await fs.access(filePath);
    } catch {
      return res.status(404).json({ error: t('invoices.pdfFileNotFound') });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="invoice-${sanitizeFilename(invoice.invoiceNumber)}.pdf"`);

    const fileBuffer = await fs.readFile(filePath);
    res.send(fileBuffer);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error downloading invoice PDF', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.pdfDownloadFailed') });
  }
});

// POST /api/invoices/:id/regenerate-pdf - Regenerate invoice PDF (Admin or Cashier)
invoicesRouter.post('/:id/regenerate-pdf', authenticateToken, requireRole(['ADMIN', 'CASHIER']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const invoice = await regenerateInvoicePdf(id);
    res.json({ data: invoice });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('not found')) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }
    if (message.includes('voided')) {
      return res.status(400).json({ error: t('invoices.cannotViewVoidedPdf') });
    }
    logError(error instanceof Error ? error : 'Error regenerating invoice PDF', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.pdfRegenerateFailed') });
  }
});

// POST /api/invoices/:id/retry - Retry stuck/failed invoice generation
invoicesRouter.post('/:id/retry', authenticateToken, requireRole(['ADMIN']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const id = parseIdParam(req.params.id);
    if (!id) {
      return res.status(400).json({ error: t('invoices.invalidInput') });
    }
    const userId = req.user?.id;
    const userRole = req.user?.role;

    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    const isAdmin = isAdminRole(userRole);

    const invoice = await invoiceService.getInvoiceById(id);

    if (!invoice) {
      return res.status(404).json({ error: t('invoices.notFound') });
    }

    if (!isAdmin && invoice.issuedBy !== userId) {
      return res.status(403).json({ error: t('errors:auth.accessDenied') });
    }

    if (invoice.generationStatus !== 'failed' && invoice.generationStatus !== 'pending') {
      return res.status(400).json({ error: t('invoices.canOnlyRetryGeneration') });
    }

    // Re-queue without stomping in-flight rows; resets the backoff ladder
    const resetCount = await resetInvoiceQueueForRetry(id);

    // No queue row yet (e.g. stuck before ever being queued) - create one
    if (resetCount === 0) {
      const existingInvoice = await invoiceService.getInvoiceById(id);
      if (existingInvoice && existingInvoice.generationStatus !== 'completed') {
        const { addInvoiceToQueue } = await import('../services/invoiceQueueService');
        await addInvoiceToQueue(id);
      }
    }

    const updatedInvoice = await invoiceService.getInvoiceById(id);

    res.json({ data: updatedInvoice });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error retrying invoice generation', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('invoices.retryFailed') });
  }
});

export default invoicesRouter;
