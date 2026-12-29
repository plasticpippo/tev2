import { db } from '../db';
import { logError, logInfo } from '../utils/logger';
import { randomUUID } from 'crypto';
import {
  CreateInvoiceInput,
  UpdateInvoiceInput,
  IssueInvoiceInput,
  VoidInvoiceInput,
  InvoiceFilters,
  InvoicePagination,
  InvoiceListResult,
  InvoiceResponseDTO,
  InvoiceCustomerSnapshot,
  toInvoiceDTO,
  toInvoiceDTOArray,
} from '../types/invoice';
import { Prisma } from '@prisma/client';
import { generateNextInvoiceNumberWithTx } from './invoiceNumberService';
import { withDocumentTransactionLock, TransactionClient } from './documentLock';
import { prepareInvoiceTemplateData, generateInvoicePDF } from './invoiceTemplateService';
import { savePDFToStorage, deletePDFFromStorage } from './pdfService';
import { getBusinessSnapshot, calculateTaxBreakdown, transformItemsSnapshot } from './receiptService';
import { addInvoiceToQueue } from './invoiceQueueService';

function isUniqueConstraintViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

async function getInvoiceCustomerSnapshot(customerId: number): Promise<InvoiceCustomerSnapshot | null> {
  const customer = await db.customer.findFirst({
    where: { id: customerId, deletedAt: null },
  });

  if (!customer) {
    return null;
  }

  return {
    id: customer.id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    vatNumber: customer.vatNumber,
    fiscalCode: customer.fiscalCode,
    address: customer.address,
    city: customer.city,
    postalCode: customer.postalCode,
    country: customer.country,
  };
}

async function computeDueDate(issuedAt: Date): Promise<Date> {
  const settings = await db.settings.findFirst();
  const termsDays = settings?.invoicePaymentTermsDays ?? 30;
  const due = new Date(issuedAt);
  due.setDate(due.getDate() + termsDays);
  return due;
}

/**
 * A sale can carry a receipt OR an invoice, never both.
 * Must run inside withDocumentTransactionLock - the cross-table rule cannot be
 * enforced by a unique index alone. Throws when either document already exists.
 */
async function assertNoDocumentForTransaction(
  tx: TransactionClient,
  transactionId: number
): Promise<void> {
  const existingInvoice = await tx.invoice.findUnique({
    where: { transactionId },
  });

  if (existingInvoice) {
    throw new Error('Invoice already exists for this transaction');
  }

  const existingReceipt = await tx.receipt.findFirst({
    where: { transactionId },
  });

  if (existingReceipt) {
    throw new Error('Receipt already exists for this transaction');
  }
}

export async function createInvoiceFromTransaction(
  transactionId: number,
  userId: number,
  input: CreateInvoiceInput
): Promise<InvoiceResponseDTO> {
  const transaction = await db.transaction.findUnique({
    where: { id: transactionId },
  });

  if (!transaction) {
    throw new Error('Transaction not found');
  }

  const settings = await db.settings.findFirst();
  const taxMode = (settings?.taxMode || 'exclusive') as 'inclusive' | 'exclusive' | 'none';

  const businessSnapshot = await getBusinessSnapshot();
  const customerSnapshot = input.customerId ? await getInvoiceCustomerSnapshot(input.customerId) : null;
  const itemsSnapshot = transformItemsSnapshot(transaction.items);
  const taxBreakdown = calculateTaxBreakdown(transaction.items, taxMode, Number(transaction.subtotal), Number(transaction.tax));

  try {
    const invoice = await withDocumentTransactionLock(transactionId, async (tx) => {
      await assertNoDocumentForTransaction(tx, transactionId);

      return tx.invoice.create({
        data: {
          tenantId: transaction.tenantId,
          invoiceNumber: `DRAFT-${randomUUID()}`,
          transactionId,
          customerId: input.customerId ?? null,
          status: 'draft',
          businessSnapshot: businessSnapshot as unknown as Prisma.InputJsonValue,
          customerSnapshot: customerSnapshot === null ? Prisma.DbNull : customerSnapshot as unknown as Prisma.InputJsonValue,
          subtotal: transaction.subtotal,
          tax: transaction.tax,
          taxBreakdown: taxBreakdown === null ? Prisma.DbNull : taxBreakdown as unknown as Prisma.InputJsonValue,
          discount: transaction.discount,
          discountReason: transaction.discountReason,
          tip: transaction.tip,
          total: transaction.total,
          paymentMethod: transaction.paymentMethod,
          itemsSnapshot: itemsSnapshot as unknown as Prisma.InputJsonValue,
          notes: input.notes ?? null,
          internalNotes: input.internalNotes ?? null,
          dueDate: input.dueDate ?? null,
          issuedBy: userId,
          version: 0,
        },
      });
    });

    return toInvoiceDTO(invoice);
  } catch (error) {
    // A concurrent request created an invoice for this transaction first
    if (isUniqueConstraintViolation(error)) {
      throw new Error('Invoice already exists for this transaction');
    }
    throw error;
  }
}

export interface InvoiceCreationResult {
  invoice: {
    id: number;
    number?: string;
    status: string;
    pdfUrl?: string;
  };
}

/**
 * Immediate invoice issuance from the payment modal. Mirrors the receipt
 * flow: on PDF failure the invoice is queued for the generation worker
 * and a 'queued' status is returned.
 */
type LockedInvoiceResult = {
  invoice: Prisma.InvoiceGetPayload<{}>;
  preExisting: boolean;
};

export async function createInvoiceFromPayment(options: {
  transactionId: number;
  userId: number;
  customerId: number;
}): Promise<InvoiceCreationResult> {
  const { transactionId, userId, customerId } = options;

  const transaction = await db.transaction.findUnique({
    where: { id: transactionId },
  });

  if (!transaction) {
    throw new Error('Transaction not found');
  }

  const customerSnapshot = await getInvoiceCustomerSnapshot(customerId);

  if (!customerSnapshot) {
    throw new Error('Customer not found');
  }

  const settings = await db.settings.findFirst();
  const taxMode = (settings?.taxMode || 'exclusive') as 'inclusive' | 'exclusive' | 'none';

  const businessSnapshot = await getBusinessSnapshot();
  const itemsSnapshot = transformItemsSnapshot(transaction.items);
  const taxBreakdown = calculateTaxBreakdown(transaction.items, taxMode, Number(transaction.subtotal), Number(transaction.tax));

  const issuedAt = new Date();
  const dueDate = await computeDueDate(issuedAt);

  const { invoice, preExisting } = await withDocumentTransactionLock(
    transactionId,
    async (tx): Promise<LockedInvoiceResult> => {
      const existingInvoice = await tx.invoice.findUnique({
        where: { transactionId },
      });

      if (existingInvoice) {
        return { invoice: existingInvoice, preExisting: true };
      }

      const existingReceipt = await tx.receipt.findFirst({
        where: { transactionId },
      });

      if (existingReceipt) {
        throw new Error('Receipt already exists for this transaction');
      }

      const invoiceNumber = await generateNextInvoiceNumberWithTx(tx, transaction.tenantId);

      const created = await tx.invoice.create({
        data: {
          tenantId: transaction.tenantId,
          invoiceNumber,
          transactionId,
          customerId,
          status: 'issued',
          businessSnapshot: businessSnapshot as unknown as Prisma.InputJsonValue,
          customerSnapshot: customerSnapshot as unknown as Prisma.InputJsonValue,
          subtotal: transaction.subtotal,
          tax: transaction.tax,
          taxBreakdown: taxBreakdown === null ? Prisma.DbNull : taxBreakdown as unknown as Prisma.InputJsonValue,
          discount: transaction.discount,
          discountReason: transaction.discountReason,
          tip: transaction.tip,
          total: transaction.total,
          paymentMethod: transaction.paymentMethod,
          itemsSnapshot: itemsSnapshot as unknown as Prisma.InputJsonValue,
          dueDate,
          issuedBy: userId,
          issuedAt,
          issuedFromPaymentModal: true,
          generationStatus: 'pending',
          version: 0,
        },
      });

      return { invoice: created, preExisting: false };
    }
  ).catch(async (error): Promise<LockedInvoiceResult> => {
    // Lost a race with a concurrent creation for the same transaction -
    // report the winner (idempotent double-submit)
    if (isUniqueConstraintViolation(error)) {
      const existing = await db.invoice.findUnique({ where: { transactionId } });
      if (existing) {
        return { invoice: existing, preExisting: true };
      }
    }
    throw error;
  });

  if (preExisting) {
    return {
      invoice: {
        id: invoice.id,
        number: invoice.invoiceNumber,
        status: invoice.status,
        pdfUrl: invoice.pdfPath ? `/api/invoices/${invoice.id}/pdf` : undefined,
      },
    };
  }

  try {
    const invoiceDTO = toInvoiceDTO(invoice);
    const templateData = prepareInvoiceTemplateData(invoiceDTO);
    const pdfResult = await generateInvoicePDF(templateData);
    await savePDFToStorage(pdfResult.buffer, pdfResult.filename, 'invoice');

    const updatedInvoice = await db.invoice.update({
      where: { id: invoice.id },
      data: {
        pdfPath: pdfResult.filename,
        pdfGeneratedAt: pdfResult.generatedAt,
        generationStatus: 'completed',
        version: { increment: 1 },
      },
    });

    return {
      invoice: {
        id: updatedInvoice.id,
        number: updatedInvoice.invoiceNumber,
        status: 'issued',
        pdfUrl: `/api/invoices/${updatedInvoice.id}/pdf`,
      },
    };
  } catch (pdfError) {
    logError('Failed to generate invoice PDF immediately, queuing for retry:', {
      invoiceId: invoice.id,
      error: pdfError instanceof Error ? pdfError.message : 'Unknown error',
    });

    await addInvoiceToQueue(invoice.id);

    return {
      invoice: {
        id: invoice.id,
        number: invoice.invoiceNumber,
        status: 'queued',
      },
    };
  }
}

export async function getInvoiceById(id: number): Promise<InvoiceResponseDTO | null> {
  const invoice = await db.invoice.findUnique({
    where: { id },
  });

  return invoice ? toInvoiceDTO(invoice) : null;
}

export async function getInvoiceByTransactionId(transactionId: number): Promise<InvoiceResponseDTO | null> {
  const invoice = await db.invoice.findFirst({
    where: { transactionId },
  });

  return invoice ? toInvoiceDTO(invoice) : null;
}

export async function listInvoices(
  filters: InvoiceFilters = {},
  pagination: InvoicePagination = { page: 1, limit: 20 }
): Promise<InvoiceListResult> {
  const { page, limit, sortBy = 'createdAt', sortOrder = 'desc' } = pagination;

  const where: Prisma.InvoiceWhereInput = {};

  if (filters.invoiceNumber) {
    where.invoiceNumber = { contains: filters.invoiceNumber };
  }

  if (filters.transactionId) {
    where.transactionId = filters.transactionId;
  }

  if (filters.customerId) {
    where.customerId = filters.customerId;
  }

  if (filters.status) {
    where.status = Array.isArray(filters.status)
      ? { in: filters.status }
      : filters.status;
  }

  if (filters.generationStatus) {
    where.generationStatus = Array.isArray(filters.generationStatus)
      ? { in: filters.generationStatus }
      : filters.generationStatus;
  }

  if (filters.issuedAtFrom || filters.issuedAtTo) {
    where.issuedAt = {
      ...(filters.issuedAtFrom && { gte: filters.issuedAtFrom }),
      ...(filters.issuedAtTo && { lte: filters.issuedAtTo }),
    };
  }

  if (filters.createdAtFrom || filters.createdAtTo) {
    where.createdAt = {
      ...(filters.createdAtFrom && { gte: filters.createdAtFrom }),
      ...(filters.createdAtTo && { lte: filters.createdAtTo }),
    };
  }

  const totalCount = await db.invoice.count({ where });
  const totalPages = Math.ceil(totalCount / limit);

  const invoices = await db.invoice.findMany({
    where,
    orderBy: { [sortBy]: sortOrder },
    skip: (page - 1) * limit,
    take: limit,
  });

  return {
    invoices: toInvoiceDTOArray(invoices),
    pagination: {
      page,
      limit,
      totalCount,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
  };
}

export async function updateDraftInvoice(
  id: number,
  input: UpdateInvoiceInput
): Promise<InvoiceResponseDTO> {
  const invoice = await db.invoice.findUnique({
    where: { id },
  });

  if (!invoice) {
    throw new Error('Invoice not found');
  }

  if (invoice.status !== 'draft') {
    throw new Error('Only draft invoices can be updated');
  }

  const customerData: { customerId: number | null; customerSnapshot: Prisma.InputJsonValue | typeof Prisma.DbNull } | null =
    input.customerId === undefined
      ? null
      : input.customerId === null
        ? { customerId: null, customerSnapshot: Prisma.DbNull }
        : await (async () => {
            const snapshot = await getInvoiceCustomerSnapshot(input.customerId!);
            if (!snapshot) {
              throw new Error('Customer not found');
            }
            return {
              customerId: input.customerId!,
              customerSnapshot: snapshot as unknown as Prisma.InputJsonValue,
            };
          })();

  const updatedInvoice = await db.invoice.update({
    where: { id },
    data: {
      ...(customerData && {
        customerId: customerData.customerId,
        customerSnapshot: customerData.customerSnapshot,
      }),
      ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
      ...(input.notes !== undefined && { notes: input.notes }),
      ...(input.internalNotes !== undefined && { internalNotes: input.internalNotes }),
      version: { increment: 1 },
    },
  });

  return toInvoiceDTO(updatedInvoice);
}

export async function issueInvoice(
  id: number,
  userId: number,
  input?: IssueInvoiceInput
): Promise<InvoiceResponseDTO> {
  const invoice = await db.invoice.findUnique({
    where: { id },
  });

  if (!invoice) {
    throw new Error('Invoice not found');
  }

  if (invoice.status !== 'draft') {
    throw new Error('Only draft invoices can be issued');
  }

  let customerSnapshot = invoice.customerSnapshot as unknown as InvoiceCustomerSnapshot | null;
  let customerId = invoice.customerId;
  let customerChanged = false;

  if (input?.customerId === null) {
    customerId = null;
    customerSnapshot = null;
    customerChanged = true;
  } else if (input?.customerId && input.customerId !== invoice.customerId) {
    customerId = input.customerId;
    customerSnapshot = await getInvoiceCustomerSnapshot(input.customerId);
    if (!customerSnapshot) {
      throw new Error('Customer not found');
    }
    customerChanged = true;
  }

  const issuedAt = new Date();
  const dueDate = input?.dueDate ?? invoice.dueDate ?? await computeDueDate(issuedAt);

  const updatedInvoice = await db.$transaction(async (tx) => {
    // Claim the invoice atomically: the status guard makes a concurrent
    // double-issue fail here instead of both allocating a fiscal number
    const claim = await tx.invoice.updateMany({
      where: { id, status: 'draft' },
      data: {
        status: 'issuing',
        // Set here (not just on PDF failure) so reconcileOrphanedPendingInvoices
        // can heal a crash between the claim and the PDF completion
        generationStatus: 'pending',
      },
    });

    if (claim.count === 0) {
      throw new Error('Only draft invoices can be issued');
    }

    // Number is allocated only after the claim, so the race loser burns none
    const invoiceNumber = await generateNextInvoiceNumberWithTx(tx, invoice.tenantId);

    return tx.invoice.update({
      where: { id },
      data: {
        invoiceNumber,
        status: 'issuing',
        issuedAt,
        issuedBy: userId,
        customerId,
        ...(customerChanged && {
          customerSnapshot: customerSnapshot === null
            ? Prisma.DbNull
            : customerSnapshot as unknown as Prisma.InputJsonValue,
        }),
        dueDate,
        notes: input?.notes ?? invoice.notes,
        version: { increment: 1 },
      },
    });
  }, { timeout: 20_000, maxWait: 10_000 });

  try {
    const invoiceDTO = toInvoiceDTO(updatedInvoice);
    const templateData = prepareInvoiceTemplateData(invoiceDTO);
    const pdfResult = await generateInvoicePDF(templateData);
    await savePDFToStorage(pdfResult.buffer, pdfResult.filename, 'invoice');

    const finalInvoice = await db.invoice.update({
      where: { id },
      data: {
        pdfPath: pdfResult.filename,
        pdfGeneratedAt: pdfResult.generatedAt,
        status: 'issued',
        generationStatus: 'completed',
        version: { increment: 1 },
      },
    });

    return toInvoiceDTO(finalInvoice);
  } catch (pdfError) {
    logError('Failed to generate PDF on invoice issue', {
      invoiceId: id,
      error: pdfError instanceof Error ? pdfError.message : 'Unknown error',
    });

    // Keep the allocated fiscal number, issuedAt and 'issuing' status — the
    // number was consumed from the counter and must never be burned/mutated
    // (no DRAFT-uuid rewrite). Park the invoice in the generation queue,
    // which already retries with backoff.
    try {
      await db.invoice.update({
        where: { id },
        data: {
          generationStatus: 'pending',
        },
      });
      await addInvoiceToQueue(id);
    } catch (queueError) {
      logError('Failed to queue invoice for PDF retry after generation failure', {
        invoiceId: id,
        error: queueError instanceof Error ? queueError.message : 'Unknown error',
      });
    }

    throw new Error(`Invoice issuance failed: PDF generation error - ${pdfError instanceof Error ? pdfError.message : 'Unknown error'}`);
  }
}

export async function voidInvoice(
  id: number,
  userId: number,
  input: VoidInvoiceInput
): Promise<InvoiceResponseDTO> {
  const invoice = await db.invoice.findUnique({
    where: { id },
  });

  if (!invoice) {
    throw new Error('Invoice not found');
  }

  if (invoice.status !== 'issued') {
    throw new Error('Only issued invoices can be voided');
  }

  if (!input.reason || input.reason.trim() === '') {
    throw new Error('Void reason is required');
  }

  // Atomic claim: only one concurrent void can flip 'issued'→'voided'
  const claim = await db.invoice.updateMany({
    where: { id, status: 'issued' },
    data: {
      status: 'voided',
      voidedAt: new Date(),
      voidReason: input.reason.trim(),
      voidedBy: userId,
      // The PDF file is deleted below - don't leave a dangling pointer in the DTO
      pdfPath: null,
      pdfGeneratedAt: null,
      version: { increment: 1 },
    },
  });

  if (claim.count === 0) {
    throw new Error('Only issued invoices can be voided');
  }

  const updatedInvoice = await db.invoice.findUnique({
    where: { id },
  });

  if (!updatedInvoice) {
    throw new Error('Invoice not found');
  }

  if (invoice.pdfPath) {
    try {
      await deletePDFFromStorage(invoice.pdfPath, 'invoice');
      logInfo(`PDF deleted for voided invoice ${invoice.id}`, {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        pdfPath: invoice.pdfPath,
      });
    } catch (error) {
      logError(`Failed to delete PDF on void: ${invoice.pdfPath}`, {
        invoiceId: invoice.id,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return toInvoiceDTO(updatedInvoice);
}

export async function updateInvoicePdfPath(
  id: number,
  pdfPath: string,
  pdfGeneratedAt: Date
): Promise<InvoiceResponseDTO> {
  const current = await db.invoice.findUnique({
    where: { id },
    select: { status: true },
  });

  const invoice = await db.invoice.update({
    where: { id },
    data: {
      pdfPath,
      pdfGeneratedAt,
      generationStatus: 'completed',
      // Heal invoices stuck in 'issuing' by a crash between number
      // allocation and PDF completion
      ...(current?.status === 'issuing' ? { status: 'issued' as const } : {}),
    },
  });

  return toInvoiceDTO(invoice);
}

export async function regenerateInvoicePdf(id: number): Promise<InvoiceResponseDTO> {
  const invoice = await db.invoice.findUnique({
    where: { id },
  });

  if (!invoice) {
    throw new Error('Invoice not found');
  }

  if (invoice.status === 'voided') {
    throw new Error('Cannot regenerate PDF for voided invoice');
  }

  const oldPdfPath = invoice.pdfPath;

  // Render and persist the new PDF before touching the old one, so a failed
  // render leaves the invoice pointing at a file that still exists
  const invoiceDTO = toInvoiceDTO(invoice);
  const templateData = prepareInvoiceTemplateData(invoiceDTO);
  const pdfResult = await generateInvoicePDF(templateData);
  await savePDFToStorage(pdfResult.buffer, pdfResult.filename, 'invoice');

  const updatedInvoice = await updateInvoicePdfPath(id, pdfResult.filename, pdfResult.generatedAt);

  if (oldPdfPath && oldPdfPath !== pdfResult.filename) {
    try {
      await deletePDFFromStorage(oldPdfPath, 'invoice');
    } catch {
      // File may already be gone
    }
  }

  return updatedInvoice;
}
