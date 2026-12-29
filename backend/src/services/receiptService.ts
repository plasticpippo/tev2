import { db } from '../db';
import { logInfo, logError } from '../utils/logger';
import { randomUUID } from 'crypto';
import {
  CreateReceiptInput,
  UpdateReceiptInput,
  IssueReceiptInput,
  VoidReceiptInput,
  ReceiptFilters,
  ReceiptPagination,
  ReceiptListResult,
  ReceiptResponseDTO,
  BusinessSnapshot,
  CustomerSnapshot,
  TaxBreakdownItem,
  ReceiptItemSnapshot,
  toReceiptDTO,
  toReceiptDTOArray,
} from '../types/receipt';
import { Prisma } from '@prisma/client';
import { generateNextReceiptNumberWithTx } from './receiptNumberService';
import { withDocumentTransactionLock } from './documentLock';
import { renderReceiptPDF, prepareReceiptTemplateData } from './receiptTemplateService';
import { savePDFToStorage, deletePDFFromStorage } from './pdfService';
import { getLogoUrl } from './logoUploadService';
import { renderEmailHtml, renderEmailText } from './emailTemplateService';
import { addToQueue } from './receiptQueueService';
import { addMoney, roundMoney, multiplyMoney, subtractMoney, divideMoney, allocateLineTotals } from '../utils/money';

// Local twin of invoiceService's helper — a shared import here would be
// circular (invoiceService already imports from this module)
export function isUniqueConstraintViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export async function getBusinessSnapshot(): Promise<BusinessSnapshot> {
  const settings = await db.settings.findFirst();

  if (!settings) {
    return {
      name: '',
      address: null,
      city: null,
      postalCode: null,
      country: null,
      phone: null,
      email: null,
      vatNumber: null,
      logoPath: null,
      legalText: null,
    };
  }

  // For PDF generation, we need an absolute URL for the logo
  // Puppeteer can't load relative URLs when generating PDFs
  let logoPath: string | null = null;
  if (settings.businessLogoPath) {
    const baseUrl = process.env.URL || 'http://localhost:3001';
    const relativeLogoPath = getLogoUrl(settings.businessLogoPath);
    logoPath = `${baseUrl}${relativeLogoPath}`;
  }

  return {
    name: settings.businessName || '',
    address: settings.businessAddress,
    city: settings.businessCity,
    postalCode: settings.businessPostalCode,
    country: settings.businessCountry,
    phone: settings.businessPhone,
    email: settings.businessEmail,
    vatNumber: settings.vatNumber,
    logoPath,
    legalText: settings.businessLegalText,
  };
}

async function getCustomerSnapshot(customerId: number): Promise<CustomerSnapshot | null> {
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
    address: customer.address,
    city: customer.city,
    postalCode: customer.postalCode,
    country: customer.country,
  };
}

/**
 * Splits an ALREADY-ROUNDED line total into taxable amount + tax with the
 * same per-line semantics as computeLineTax (inclusive: tax extracted from
 * the total; exclusive: tax added on top; none: zero). Used on
 * discount-scaled line totals where computeLineTax's own price×quantity
 * step must be bypassed — the payment path (transactions.ts) and the
 * document breakdowns below must produce the identical split.
 */
export function splitLineTax(
  lineTotal: number,
  taxRate: number,
  taxMode: 'inclusive' | 'exclusive' | 'none'
): { taxableAmount: number; taxAmount: number } {
  if (taxMode === 'inclusive' && taxRate > 0) {
    const taxableAmount = roundMoney(divideMoney(lineTotal, 1 + taxRate));
    return { taxableAmount, taxAmount: roundMoney(subtractMoney(lineTotal, taxableAmount)) };
  }
  if (taxMode === 'exclusive' && taxRate > 0) {
    return { taxableAmount: lineTotal, taxAmount: roundMoney(multiplyMoney(lineTotal, taxRate)) };
  }
  return { taxableAmount: lineTotal, taxAmount: 0 };
}

export function calculateTaxBreakdown(
  items: any,
  taxMode: 'inclusive' | 'exclusive' | 'none' = 'exclusive',
  storedSubtotal?: number,
  storedTax?: number
): TaxBreakdownItem[] | null {
  const parsedItems = typeof items === 'string' ? JSON.parse(items) : items;

  // Per-line amounts are collected first so the rounding remainder can be
  // reconciled (Issue 12) before aggregation — see the allocation below.
  const lines: { key: string; rateName: string; ratePercent: number; total: number; tax: number }[] = [];

  for (const item of parsedItems) {
    const taxRateName = item.taxRateName || 'Standard';
    // Default to 22% only when the rate is missing entirely; an explicit 0%
    // (exempt) must survive as 0, not fall back to the default
    const taxRatePercent = item.taxRatePercent ?? Math.round((item.effectiveTaxRate ?? 0.22) * 100);
    const effectiveTaxRate = taxRatePercent / 100;
    const key = `${taxRateName}-${taxRatePercent}`;

    // Discount-aware (Issue 5): createTransactionCore scales each line by
    // the order-level discount factor and stores that factor on the item,
    // so the printed VAT reflects the amount actually paid. The stored
    // factor is server-computed (any client-supplied value is overwritten
    // at payment time); legacy items without it are undiscounted.
    const discountFactor =
      typeof item.discountFactor === 'number' && item.discountFactor >= 0 && item.discountFactor <= 1
        ? item.discountFactor
        : 1;
    const lineTotal = multiplyMoney(Number(item.price), item.quantity);
    const discountedLineTotal =
      discountFactor === 1 ? lineTotal : roundMoney(multiplyMoney(lineTotal, discountFactor));

    // Canonical per-line computation — must match the payment path exactly
    const { taxAmount } = splitLineTax(discountedLineTotal, effectiveTaxRate, taxMode);
    lines.push({ key, rateName: taxRateName, ratePercent: taxRatePercent, total: discountedLineTotal, tax: taxAmount });
  }

  // Issue 12: rounding each line independently can drift a cent or two from
  // the STORED transaction.subtotal/tax (e.g. 3×€10.00 @22% inclusive with a
  // €1.00 discount → lines sum 29.01 / VAT 5.22 vs stored 29.00 / 5.23).
  // Largest line takes the remainder (same reconciliation as the COGS path in
  // analyticsService) so the printed breakdown sums exactly to the stored
  // values. OUTPUT-ONLY: nothing stored is modified. Taxable amounts are
  // derived from the reconciled totals, keeping total−tax consistent per line.
  if (typeof storedSubtotal === 'number' && storedSubtotal > 0 && lines.length > 0) {
    const totals = allocateLineTotals(lines.map((l) => l.total), storedSubtotal);
    lines.forEach((l, i) => { l.total = totals[i]; });
  }
  if (typeof storedTax === 'number' && storedTax >= 0 && lines.length > 0) {
    const taxes = allocateLineTotals(lines.map((l) => l.tax), storedTax);
    lines.forEach((l, i) => { l.tax = taxes[i]; });
  }

  const breakdown: Map<string, TaxBreakdownItem> = new Map();
  for (const line of lines) {
    const taxableAmount = taxMode === 'inclusive' ? roundMoney(subtractMoney(line.total, line.tax)) : line.total;

    if (breakdown.has(line.key)) {
      const existing = breakdown.get(line.key)!;
      existing.taxableAmount = roundMoney(addMoney(existing.taxableAmount, taxableAmount));
      existing.taxAmount = roundMoney(addMoney(existing.taxAmount, line.tax));
    } else {
      breakdown.set(line.key, {
        rateName: line.rateName,
        ratePercent: line.ratePercent,
        taxableAmount,
        taxAmount: line.tax,
      });
    }
  }

  const result = Array.from(breakdown.values());
  return result.length > 0 ? result : null;
}

function isReceiptItem(item: unknown): item is ReceiptItemSnapshot {
  return typeof item === 'object' && item !== null &&
    'id' in item && 'variantId' in item && 'productId' in item &&
    'name' in item && 'price' in item && 'quantity' in item;
}

export function transformItemsSnapshot(items: unknown): ReceiptItemSnapshot[] {
  const parsedItems = typeof items === 'string' ? JSON.parse(items) : items;
  if (!Array.isArray(parsedItems)) {
    return [];
  }
  return parsedItems.filter(isReceiptItem).map((item) => ({
    id: item.id,
    variantId: item.variantId,
    productId: item.productId,
    name: item.name,
    price: Number(item.price),
    quantity: item.quantity,
    taxRateId: item.taxRateId,
    taxRateName: item.taxRateName,
    taxRatePercent: item.taxRatePercent,
    // Keep the server-computed paid-split factor: document line totals and
    // tax breakdowns must reflect the amount actually paid (see calculateTaxBreakdown)
    discountFactor: item.discountFactor,
  }));
}

function isBusinessSnapshot(value: unknown): value is BusinessSnapshot {
  return typeof value === 'object' && value !== null &&
    'name' in value && typeof (value as BusinessSnapshot).name === 'string';
}

function isCustomerSnapshot(value: unknown): value is CustomerSnapshot {
  return typeof value === 'object' && value !== null &&
    'id' in value && 'name' in value &&
    typeof (value as CustomerSnapshot).id === 'number' &&
    typeof (value as CustomerSnapshot).name === 'string';
}

function isTaxBreakdownItem(value: unknown): value is TaxBreakdownItem {
  return typeof value === 'object' && value !== null &&
    'rateName' in value && 'ratePercent' in value &&
    'taxableAmount' in value && 'taxAmount' in value;
}

export async function createReceiptFromTransaction(
  transactionId: number,
  userId: number,
  input: CreateReceiptInput
): Promise<ReceiptResponseDTO> {
  const transaction = await db.transaction.findUnique({
    where: { id: transactionId },
  });

  if (!transaction) {
    throw new Error('Transaction not found');
  }

  const settings = await db.settings.findFirst();
  const taxMode = (settings?.taxMode || 'exclusive') as 'inclusive' | 'exclusive' | 'none';

  const businessSnapshot = await getBusinessSnapshot();
  const customerSnapshot = input.customerId ? await getCustomerSnapshot(input.customerId) : null;
  const itemsSnapshot = transformItemsSnapshot(transaction.items);
  // Issue 12: pass the stored authoritative totals so the printed VAT
  // breakdown reconciles to transaction.subtotal/tax exactly
  const taxBreakdown = calculateTaxBreakdown(
    transaction.items,
    taxMode,
    Number(transaction.subtotal),
    Number(transaction.tax)
  );

  const receipt = await withDocumentTransactionLock(transactionId, async (tx) => {
    const existingReceipt = await tx.receipt.findFirst({
      where: { transactionId },
    });

    if (existingReceipt) {
      throw new Error('Receipt already exists for this transaction');
    }

    // A sale can carry a receipt OR an invoice, never both
    const existingInvoice = await tx.invoice.findUnique({
      where: { transactionId },
    });

    if (existingInvoice) {
      throw new Error('Invoice already exists for this transaction');
    }

    return tx.receipt.create({
      data: {
        tenantId: transaction.tenantId,
        receiptNumber: `DRAFT-${randomUUID()}`,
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

        issuedBy: userId,
        version: 0,
      },
    });
  }).catch((error) => {
    // Unique constraint on transactionId: a concurrent request created the
    // receipt first — treat as idempotent replay, mirror invoiceService
    if (isUniqueConstraintViolation(error)) {
      throw new Error('Receipt already exists for this transaction');
    }
    throw error;
  });

  return toReceiptDTO(receipt);
}

export async function getReceiptById(id: number): Promise<ReceiptResponseDTO | null> {
  const receipt = await db.receipt.findUnique({
    where: { id },
  });
  
  return receipt ? toReceiptDTO(receipt) : null;
}

export async function getReceiptByNumber(receiptNumber: string): Promise<ReceiptResponseDTO | null> {
  const receipt = await db.receipt.findFirst({
    where: { receiptNumber },
  });
  
  return receipt ? toReceiptDTO(receipt) : null;
}

export async function getReceiptByTransactionId(transactionId: number): Promise<ReceiptResponseDTO | null> {
  const receipt = await db.receipt.findFirst({
    where: { transactionId },
  });
  
  return receipt ? toReceiptDTO(receipt) : null;
}

export async function listReceipts(
  filters: ReceiptFilters = {},
  pagination: ReceiptPagination = { page: 1, limit: 20 }
): Promise<ReceiptListResult> {
  const { page, limit, sortBy = 'createdAt', sortOrder = 'desc' } = pagination;
  
  const where: Prisma.ReceiptWhereInput = {};
  
  if (filters.receiptNumber) {
    where.receiptNumber = { contains: filters.receiptNumber, mode: 'insensitive' };
  }
  
  if (filters.transactionId) {
    where.transactionId = filters.transactionId;
  }
  
  if (filters.customerId) {
    where.customerId = filters.customerId;
  }
  
  if (filters.status) {
    if (Array.isArray(filters.status)) {
      where.status = { in: filters.status };
    } else {
      where.status = filters.status;
    }
  }
  
  if (filters.emailStatus) {
    where.emailStatus = filters.emailStatus;
  }

  if (filters.generationStatus) {
    if (Array.isArray(filters.generationStatus)) {
      where.generationStatus = { in: filters.generationStatus };
    } else {
      where.generationStatus = filters.generationStatus;
    }
  }

  if (filters.issuedAtFrom || filters.issuedAtTo) {
    where.issuedAt = {};
    if (filters.issuedAtFrom) {
      where.issuedAt.gte = filters.issuedAtFrom;
    }
    if (filters.issuedAtTo) {
      where.issuedAt.lte = filters.issuedAtTo;
    }
  }
  
  if (filters.createdAtFrom || filters.createdAtTo) {
    where.createdAt = {};
    if (filters.createdAtFrom) {
      where.createdAt.gte = filters.createdAtFrom;
    }
    if (filters.createdAtTo) {
      where.createdAt.lte = filters.createdAtTo;
    }
  }
  
  if (filters.search) {
    where.OR = [
      { receiptNumber: { contains: filters.search, mode: 'insensitive' } },
      // MySQL JSON path must be rooted ($.name); bare 'name' → error 3143.
      { customerSnapshot: { path: ['name'], string_contains: filters.search } },
      { emailRecipient: { contains: filters.search, mode: 'insensitive' } },
    ];
  }
  
  const totalCount = await db.receipt.count({ where });
  const totalPages = Math.ceil(totalCount / limit);
  
  const receipts = await db.receipt.findMany({
    where,
    orderBy: { [sortBy]: sortOrder },
    skip: (page - 1) * limit,
    take: limit,
  });
  
  return {
    receipts: toReceiptDTOArray(receipts),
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

export async function issueDraftReceipt(
  id: number,
  userId: number,
  input?: IssueReceiptInput
): Promise<ReceiptResponseDTO> {
  const receipt = await db.receipt.findUnique({
    where: { id },
  });

  if (!receipt) {
    throw new Error('Receipt not found');
  }

  if (receipt.status !== 'draft') {
    throw new Error('Only draft receipts can be issued');
  }

  let customerSnapshot: CustomerSnapshot | null = null;
  let customerId = receipt.customerId;

  if (input?.customerId && input.customerId !== receipt.customerId) {
    customerId = input.customerId;
    customerSnapshot = await getCustomerSnapshot(input.customerId);
  } else if (receipt.customerSnapshot && isCustomerSnapshot(receipt.customerSnapshot)) {
    customerSnapshot = receipt.customerSnapshot;
  }

  const updatedReceipt = await db.$transaction(async (tx) => {
    // Claim the receipt atomically: the status guard makes a concurrent
    // double-issue fail here instead of both allocating a fiscal number
    const claim = await tx.receipt.updateMany({
      where: { id, status: 'draft' },
      data: { status: 'issuing' },
    });

    if (claim.count === 0) {
      throw new Error('Only draft receipts can be issued');
    }

    // Number is allocated only after the claim, so the race loser burns none
    const receiptNumber = await generateNextReceiptNumberWithTx(tx, receipt.tenantId);

    return tx.receipt.update({
      where: { id },
      data: {
        receiptNumber,
        status: 'issuing',
        issuedAt: new Date(),
        issuedBy: userId,
        customerId,
        customerSnapshot: customerSnapshot === null ? Prisma.DbNull : customerSnapshot as unknown as Prisma.InputJsonValue,
        notes: input?.notes ?? receipt.notes,
        version: { increment: 1 },
      },
    });
  }, { timeout: 20_000, maxWait: 10_000 });

  try {
    const receiptDTO = toReceiptDTO(updatedReceipt);
    const templateData = prepareReceiptTemplateData(receiptDTO);
    const pdfResult = await renderReceiptPDF(templateData);
    await savePDFToStorage(pdfResult.buffer, pdfResult.filename);

    const finalReceipt = await db.receipt.update({
      where: { id },
      data: {
        pdfPath: pdfResult.filename,
        pdfGeneratedAt: pdfResult.generatedAt,
        status: 'issued',
        generationStatus: 'completed',
        version: { increment: 1 },
      },
    });

    triggerAutoEmail(id, customerSnapshot, userId, 'issued receipt');

    return toReceiptDTO(finalReceipt);
  } catch (pdfError) {
    logError('Failed to generate PDF on receipt issue', { receiptId: id, error: pdfError instanceof Error ? pdfError.message : 'Unknown error' });

    // Keep the allocated fiscal number, issuedAt and 'issuing' status — the
    // number was consumed from the counter and must never be burned/mutated
    // (no DRAFT-uuid rewrite). Park the receipt in the generation queue,
    // which already retries with backoff.
    try {
      await db.receipt.update({
        where: { id },
        data: {
          generationStatus: 'pending',
        },
      });
      await addToQueue(id);
    } catch (queueError) {
      logError('Failed to queue receipt for PDF retry after generation failure', { receiptId: id, error: queueError instanceof Error ? queueError.message : 'Unknown error' });
    }

    // eslint-disable-next-line preserve-caught-error -- Error.cause requires ES2022; backend targets ES2020
    throw new Error(`Receipt issuance failed: PDF generation error - ${pdfError instanceof Error ? pdfError.message : 'Unknown error'}`);
  }
}

function triggerAutoEmail(
  receiptId: number,
  customerSnapshot: CustomerSnapshot | null,
  userId: number,
  context: string
): void {
  if (!customerSnapshot?.email) return;

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(customerSnapshot.email)) return;

  // Fire-and-forget: do not await, errors are caught internally
  (async () => {
    try {
      const emailSettings = await db.settings.findFirst();
      if (!emailSettings?.autoEmailReceipts || !emailSettings.emailEnabled) return;

      await sendReceiptEmail(receiptId, { email: customerSnapshot.email! }, userId);
      logInfo(`Auto-email queued for ${context}`, { receiptId });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logError(`Failed to auto-email ${context}`, {
        receiptId,
        error: errorMessage,
      });

      // Update receipt to surface the failure to users
      try {
        await db.receipt.update({
          where: { id: receiptId },
          data: {
            emailStatus: 'failed',
            emailErrorMessage: `Auto-email failed: ${errorMessage}`,
          },
        });
      } catch (updateError) {
        logError(`Failed to update receipt email status after auto-email failure`, {
          receiptId,
          error: updateError instanceof Error ? updateError.message : String(updateError),
        });
      }
    }
  })();
}

export async function voidReceipt(
  id: number,
  userId: number,
  input: VoidReceiptInput
): Promise<ReceiptResponseDTO> {
  const receipt = await db.receipt.findUnique({
    where: { id },
  });
  
  if (!receipt) {
    throw new Error('Receipt not found');
  }
  
  if (receipt.status !== 'issued') {
    throw new Error('Only issued receipts can be voided');
  }
  
  if (!input.reason || input.reason.trim() === '') {
    throw new Error('Void reason is required');
  }
  
  // Atomic claim: only one concurrent void can flip 'issued'→'voided'
  const claim = await db.receipt.updateMany({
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
    throw new Error('Only issued receipts can be voided');
  }

  const updatedReceipt = await db.receipt.findUnique({
    where: { id },
  });

  if (!updatedReceipt) {
    throw new Error('Receipt not found');
  }

  // Clean up PDF file when voiding (optional - can be kept for archival)
  if (receipt.pdfPath) {
    try {
      await deletePDFFromStorage(receipt.pdfPath);
      logInfo(`PDF deleted for voided receipt ${receipt.id}`, {
        receiptId: receipt.id,
        receiptNumber: receipt.receiptNumber,
        pdfPath: receipt.pdfPath,
      });
    } catch (error) {
      logError(`Failed to delete PDF on void: ${receipt.pdfPath}`, {
        receiptId: receipt.id,
        receiptNumber: receipt.receiptNumber,
        pdfPath: receipt.pdfPath,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
  
  return toReceiptDTO(updatedReceipt);
}

export async function updateDraftReceipt(
  id: number,
  data: UpdateReceiptInput
): Promise<ReceiptResponseDTO> {
  const receipt = await db.receipt.findUnique({
    where: { id },
  });
  
  if (!receipt) {
    throw new Error('Receipt not found');
  }
  
  if (receipt.status !== 'draft') {
    throw new Error('Only draft receipts can be updated');
  }
  
  let customerSnapshot: CustomerSnapshot | null = null;

  if (data.customerId !== undefined && data.customerId !== receipt.customerId) {
    customerSnapshot = data.customerId ? await getCustomerSnapshot(data.customerId) : null;
  } else if (receipt.customerSnapshot && isCustomerSnapshot(receipt.customerSnapshot)) {
    customerSnapshot = receipt.customerSnapshot;
  }

  // Conditional write: the status guard in the WHERE closes the race where a
  // concurrent issue flips the receipt to issuing between check and write.
  const updated = await db.receipt.updateMany({
    where: { id, status: 'draft' },
    data: {
      ...(data.customerId !== undefined && { customerId: data.customerId }),
      customerSnapshot: customerSnapshot === null ? Prisma.DbNull : customerSnapshot as unknown as Prisma.InputJsonValue,
      ...(data.notes !== undefined && { notes: data.notes }),
      ...(data.internalNotes !== undefined && { internalNotes: data.internalNotes }),
    },
  });
  
  if (updated.count === 0) {
    throw new Error('Only draft receipts can be updated');
  }
  
  const updatedReceipt = await db.receipt.findUnique({ where: { id } });
  
  if (!updatedReceipt) {
    throw new Error('Receipt not found');
  }
  
  return toReceiptDTO(updatedReceipt);
}

export async function updateReceiptPdfPath(
  id: number,
  pdfPath: string,
  pdfGeneratedAt: Date
): Promise<ReceiptResponseDTO> {
  const current = await db.receipt.findUnique({
    where: { id },
    select: { status: true },
  });

  const receipt = await db.receipt.update({
    where: { id },
    data: {
      pdfPath,
      pdfGeneratedAt,
      generationStatus: 'completed',
      // Heal receipts stuck in 'issuing' by a crash between number
      // allocation and PDF completion
      ...(current?.status === 'issuing' ? { status: 'issued' as const } : {}),
    },
  });

  return toReceiptDTO(receipt);
}

export interface SendReceiptEmailInput {
  email: string;
  includePdf?: boolean;
  message?: string;
}

export interface SendReceiptEmailResult {
  jobId: string;
  status: string;
  recipientEmail: string;
  receiptId: number;
  receiptNumber: string;
  createdAt: Date;
}

export async function sendReceiptEmail(
  receiptId: number,
  input: SendReceiptEmailInput,
  _userId: number
): Promise<SendReceiptEmailResult> {
  const receipt = await db.receipt.findUnique({
    where: { id: receiptId },
  });

  if (!receipt) {
    throw new Error('Receipt not found');
  }

  if (receipt.status === 'draft') {
    throw new Error('RECEIPT_NOT_ISSUED');
  }

  if (receipt.status === 'voided') {
    throw new Error('RECEIPT_VOIDED');
  }

  const settings = await db.settings.findFirst();
  if (!settings || !settings.emailEnabled) {
    throw new Error('EMAIL_SERVICE_DISABLED');
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(input.email)) {
    throw new Error('INVALID_EMAIL');
  }

  // Check for existing pending/processing jobs to prevent duplicates
  const existingJob = await db.emailQueue.findFirst({
    where: {
      receiptId,
      status: { in: ['pending', 'processing'] },
    },
    orderBy: { createdAt: 'desc' },
  });

  // Return existing job if found
  if (existingJob) {
    return {
      jobId: existingJob.id,
      status: existingJob.status,
      recipientEmail: existingJob.recipientEmail,
      receiptId,
      receiptNumber: receipt.receiptNumber,
      createdAt: existingJob.createdAt,
    };
  }


  const businessSnapshot = isBusinessSnapshot(receipt.businessSnapshot)
    ? receipt.businessSnapshot
    : { name: 'Business', address: null, city: null, postalCode: null, country: null, phone: null, email: null, vatNumber: null };
  const customerSnapshot = isCustomerSnapshot(receipt.customerSnapshot)
    ? receipt.customerSnapshot
    : { name: 'Valued Customer', id: 0, email: null, phone: null, vatNumber: null, address: null, city: null, postalCode: null, country: null };
  const itemsSnapshot: ReceiptItemSnapshot[] = Array.isArray(receipt.itemsSnapshot) ? (receipt.itemsSnapshot as unknown[]).filter(isReceiptItem) : [];
  const taxBreakdown: TaxBreakdownItem[] = Array.isArray(receipt.taxBreakdown) ? (receipt.taxBreakdown as unknown[]).filter(isTaxBreakdownItem) : [];

  const toNumber = (val: unknown) => typeof val === 'object' && val !== null && typeof (val as any).toNumber === 'function'
    ? (val as any).toNumber()
    : Number(val);
  const formatAmount = (val: unknown) => `EUR ${toNumber(val).toFixed(2)}`;

  const templateData = {
    business: {
      name: businessSnapshot.name || 'Business',
      address: businessSnapshot.address || null,
      city: businessSnapshot.city || null,
      postalCode: businessSnapshot.postalCode || null,
      country: businessSnapshot.country || null,
      phone: businessSnapshot.phone || null,
      email: businessSnapshot.email || null,
      vatNumber: businessSnapshot.vatNumber || null,
    },
    customer: {
      name: customerSnapshot.name || 'Valued Customer',
      email: input.email,
    },
    receipt: {
      number: receipt.receiptNumber,
      date: receipt.issuedAt ? new Date(receipt.issuedAt).toLocaleDateString('it-IT', { year: 'numeric', month: 'long', day: 'numeric' }) : new Date().toLocaleDateString('it-IT'),
      itemsCount: itemsSnapshot.length,
      total: formatAmount(receipt.total),
      transactionId: receipt.transactionId,
      paymentMethod: receipt.paymentMethod,
      subtotal: formatAmount(receipt.subtotal),
      hasSubtotal: toNumber(receipt.subtotal) > 0,
      tax: formatAmount(receipt.tax),
      taxBreakdown: taxBreakdown.map((tb) => ({
        rateName: tb.rateName || 'Standard',
        ratePercent: tb.ratePercent || 0,
        taxableAmount: formatAmount(tb.taxableAmount),
        taxAmount: formatAmount(tb.taxAmount),
      })),
      discount: formatAmount(receipt.discount),
      hasDiscount: toNumber(receipt.discount) > 0,
      discountReason: receipt.discountReason,
      tip: formatAmount(receipt.tip),
      hasTip: toNumber(receipt.tip) > 0,
      items: (() => {
        // Same paid-split scaling as the PDF: items carry the server-computed
        // discountFactor, line totals must match the stored (discounted) subtotal.
        // Issue 12: allocate rounding residual onto the largest line so the
        // printed lines sum exactly to the stored subtotal.
        const subtotal = toNumber(receipt.subtotal);
        const rawTotals = itemsSnapshot.map((item) => {
          const discountFactor =
            typeof item.discountFactor === 'number' && item.discountFactor >= 0 && item.discountFactor <= 1
              ? item.discountFactor
              : 1;
          const lineTotal = multiplyMoney(Number(item.price ?? (item as any).unitPrice ?? 0), item.quantity);
          return discountFactor === 1 ? lineTotal : roundMoney(multiplyMoney(lineTotal, discountFactor));
        });
        const allocatedTotals = subtotal > 0 ? allocateLineTotals(rawTotals, subtotal) : rawTotals;
        return itemsSnapshot.map((item, idx) => ({
          name: item.name,
          quantity: item.quantity,
          // `??` not `||`: a legitimate €0.00 (complimentary line) must not
          // fall through to an absent unitPrice and render 'EUR NaN'
          price: formatAmount(item.price ?? (item as any).unitPrice ?? 0),
          // Line total via the shared money util (rounds half-up to cents) —
          // plain `price * quantity` float math drifted from the PDF/canonical
          // values on fractional prices
          total: formatAmount(allocatedTotals[idx]),
        }));
      })(),
    },
    customMessage: input.message,
    locale: 'en',
  };

  const htmlContent = await renderEmailHtml(templateData);
  const textContent = await renderEmailText(templateData);

  const subject = `Receipt ${receipt.receiptNumber} - ${businessSnapshot?.name || 'Business'}`;

  const includePdf = input.includePdf !== false;

  // Create email job with final check to prevent race condition
  const emailJob = await db.$transaction(async (tx) => {
    // Check for concurrent job creation that might have occurred while rendering templates
    const concurrentJob = await tx.emailQueue.findFirst({
      where: {
        receiptId,
        status: { in: ['pending', 'processing'] },
      },
    });

    if (concurrentJob) {
      return concurrentJob;
    }

    // No concurrent job, create new one
    return await tx.emailQueue.create({
      data: {
        tenantId: receipt.tenantId,
        receiptId,
        recipientEmail: input.email,
        subject,
        htmlContent,
        textContent,
        attachmentPath: includePdf && receipt.pdfPath ? receipt.pdfPath : null,
        attachmentFilename: includePdf && receipt.pdfPath ? `${receipt.receiptNumber}.pdf` : null,
        status: 'pending',
        priority: 0,
      },
    });
  });

  return {
    jobId: emailJob.id,
    status: emailJob.status,
    recipientEmail: emailJob.recipientEmail,
    receiptId,
    receiptNumber: receipt.receiptNumber,
    createdAt: emailJob.createdAt,
  };
}
