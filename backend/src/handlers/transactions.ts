import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { db } from '../db';
import type { OrderItem, TableCheckPayment } from '../types';
import { Prisma, Transaction as PrismaTransaction } from '@prisma/client';
import { logPaymentEvent, logError, logInfo, logDebug, logWarn } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { safeJsonParse } from '../utils/jsonParser';
import { addMoney, roundMoney, subtractMoney, formatMoney, decimalToNumber, computeLineTax, multiplyMoney, allocateLineTotals } from '../utils/money';
import { splitLineTax } from '../services/receiptService';
import { deletePDFFromStorage } from '../services/pdfService';
import { requireRole } from '../middleware/authorization';
import { createReceiptFromPayment } from '../services/paymentModalReceiptService';
import { calculateTransactionCost } from '../services/costCalculationService';
import { CONSUMED_TRANSACTION_STATUSES, CONSUMED_TRANSACTION_STATUSES_MUTABLE, canonicalPaymentMethod } from '../utils/transaction';
import { CHECK_STATUS, recomputeTableStatus } from '../utils/tableStatus';

export const transactionsRouter = express.Router();

// Idempotency key expiration time in milliseconds (24 hours)
const IDEMPOTENCY_KEY_EXPIRATION_MS = 24 * 60 * 60 * 1000;

/**
 * Validates an idempotency key.
 * - Must be a string
 * - Must be 8-128 characters long
 * - Must contain only alphanumeric characters, dashes, or underscores
 * @param key - The key to validate
 * @returns The validated key string, or null if invalid/not provided
 */
export function validateIdempotencyKey(key: unknown): string | null {
  if (!key) return null;
  if (typeof key !== 'string') return null;
  
  // Allow 8-128 alphanumeric characters, dashes, underscores
  const validPattern = /^[a-zA-Z0-9_-]{8,128}$/;
  if (!validPattern.test(key)) return null;
  
  return key;
}

class TransactionError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

// Typed signal for externalTx callers (tableChecks pay): a concurrent request
// with the same idempotencyKey won the unique-constraint race (P2002). The
// caller's interactive transaction aborts regardless, so the core cannot
// resolve the replay itself — the caller catches this OUTSIDE its
// $transaction, looks up the committed winner, and returns the replay.
export class IdempotentRaceError extends Error {
  idempotencyKey: string;
  userId: number;
  constructor(idempotencyKey: string, userId: number) {
    super('Idempotency key race: a concurrent transaction with the same key already committed');
    this.name = 'IdempotentRaceError';
    this.idempotencyKey = idempotencyKey;
    this.userId = userId;
  }
}

export { TransactionError };

/**
 * Document (receipt/invoice) issuance AFTER a fiscal transaction has
 * committed. Extracted from createTransactionCore so callers that ran the
 * core with externalTx can issue documents once their OWN transaction has
 * committed (the services below read the settled transaction via the root
 * client, so issuing before commit would fail and could orphan documents).
 * Best-effort: failures are logged and surfaced as documentError; the
 * payment itself already succeeded and is not rolled back.
 */
export async function issueTransactionDocuments(opts: {
  transaction: PrismaTransaction;
  isDuplicate: boolean;
  documentChoice: 'receipt' | 'invoice' | 'none';
  invoiceCustomerId?: number;
  customerEmail?: string;
  userId: number;
  correlationId?: string;
}): Promise<{
  receipt?: { id: number; number?: string; status: string; pdfUrl?: string };
  invoice?: { id: number; number?: string; status: string; pdfUrl?: string };
  documentError?: string;
}> {
  const { transaction, isDuplicate, documentChoice, invoiceCustomerId, customerEmail, userId, correlationId } = opts;

  // Handle document (receipt or invoice) creation if requested
  let receiptResult: { id: number; number?: string; status: string; pdfUrl?: string } | undefined;
  let invoiceResult: { id: number; number?: string; status: string; pdfUrl?: string } | undefined;
  let documentError: string | undefined;
  if (documentChoice !== 'none' && !isDuplicate) {
    try {
      if (documentChoice === 'invoice') {
        const { createInvoiceFromPayment } = await import('../services/invoiceService');
        const invoiceCreationResult = await createInvoiceFromPayment({
          transactionId: transaction.id,
          userId,
          customerId: invoiceCustomerId as number,
        });
        invoiceResult = invoiceCreationResult.invoice;
      } else {
        const settings = await db.settings.findFirst();
        const issueMode = (settings?.receiptIssueMode || 'immediate') as 'immediate' | 'draft';
        const receiptCreationResult = await createReceiptFromPayment({
          transactionId: transaction.id,
          userId,
          issueMode,
          customerEmail,
        });
        receiptResult = receiptCreationResult.receipt;
      }
    } catch (error) {
      logError('Failed to create document from payment', {
        correlationId,
        transactionId: transaction.id,
        documentChoice,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      // Payment still succeeds; surface the failure so the client can tell the
      // user the document was not issued
      documentError = error instanceof Error ? error.message : 'Unknown error';
    }
  }

  // A replayed request must still tell the client which document the
  // original call created, otherwise the client cannot recover the reference
  if (documentChoice !== 'none' && isDuplicate) {
    try {
      const [existingReceipt, existingInvoice] = await Promise.all([
        db.receipt.findFirst({
          where: { transactionId: transaction.id },
          select: { id: true, receiptNumber: true, status: true, pdfPath: true },
        }),
        db.invoice.findUnique({
          where: { transactionId: transaction.id },
          select: { id: true, invoiceNumber: true, status: true, pdfPath: true },
        }),
      ]);

      if (existingReceipt) {
        receiptResult = {
          id: existingReceipt.id,
          number: existingReceipt.receiptNumber,
          status: existingReceipt.status,
          pdfUrl: existingReceipt.pdfPath ? `/api/receipts/${existingReceipt.id}/pdf` : undefined,
        };
      }

      if (existingInvoice) {
        invoiceResult = {
          id: existingInvoice.id,
          number: existingInvoice.invoiceNumber,
          status: existingInvoice.status,
          pdfUrl: existingInvoice.pdfPath ? `/api/invoices/${existingInvoice.id}/pdf` : undefined,
        };
      }
    } catch (error) {
      logError('Failed to look up existing document on idempotent replay', {
        correlationId,
        transactionId: transaction.id,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return { receipt: receiptResult, invoice: invoiceResult, documentError };
}

/**
 * The transaction-creation core of POST /api/transactions/process-payment,
 * extracted so other endpoints (table-check split payments) can create the
 * same fiscal Transaction without duplicating cost/stock/ledger logic.
 *
 * Everything that touches req/res stays in the HTTP handler: this function
 * takes validated inputs and runs the atomic DB work + receipt/document
 * issuance. Idempotency (pre-check + P2002 race fallback) is preserved —
 * a replay returns the ORIGINAL transaction with isDuplicate=true and no
 * side effects re-applied.
 */
export async function createTransactionCore(params: {
  items: Array<{ id: string; variantId: number; productId: number; name: string; price: number; quantity: number; effectiveTaxRate?: number }>;
  subtotal: number;       // expected client subtotal (validated ±0.01 like process-payment)
  tax: number;            // expected client tax (validated ±0.01)
  tip?: number;
  paymentMethod: string;
  discount?: number;
  discountReason?: string;
  tillId: number;
  tillName: string;
  idempotencyKey: string;
  userId: number;
  userName: string;
  activeTabId?: number;
  activeTableCheckId?: string;
  documentChoice: 'receipt' | 'invoice' | 'none';
  invoiceCustomerId?: number;
  customerEmail?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  correlationId?: string;
  /**
   * Skip ONLY the client-declared subtotal/tax tolerance comparisons
   * (SUBTOTAL_MISMATCH / TAX_MISMATCH). For callers whose amounts derive from
   * the same stored items the core recomputes from (table-check split pay:
   * subtotal = gross line sum, client tax unknown), the comparisons are
   * tautological or wrong in exclusive/inclusive mode. Every other validation
   * (tax rate units, quantities, prices, stock, discount) still runs, and the
   * core's canonical computed subtotal/tax/total remain authoritative for
   * storage. Client-facing endpoints must NOT set this.
   */
  skipTotalsValidation?: boolean;
  /**
   * When provided, the core runs INSIDE the caller's Prisma transaction
   * instead of opening its own db.$transaction (Prisma interactive
   * transactions do not nest). Use this when the fiscal transaction + stock
   * decrement must commit atomically with the caller's own writes (split
   * payment: check update + core). Document issuance is then DEFERRED to the
   * caller: it must call issueTransactionDocuments after its transaction
   * commits, because the receipt/invoice services read the settled
   * transaction via the root client.
   */
  externalTx?: Prisma.TransactionClient;
}): Promise<{
  transaction: PrismaTransaction;
  isDuplicate: boolean;
  receipt?: { id: number; number?: string; status: string; pdfUrl?: string };
  invoice?: { id: number; number?: string; status: string; pdfUrl?: string };
  documentError?: string;
}> {
  const {
    items, subtotal, tax, tip, paymentMethod: rawPaymentMethod, discount, discountReason,
    tillId, tillName, idempotencyKey, userId: authenticatedUserId,
    userName: authenticatedUserName, activeTabId, activeTableCheckId,
    documentChoice, invoiceCustomerId, customerEmail,
    ipAddress, userAgent, correlationId,
  } = params;
  // Store one spelling ('Cash'/'Card') whatever casing the client sent.
  const paymentMethod = canonicalPaymentMethod(rawPaymentMethod);
  const externalTx = params.externalTx;
  const skipTotalsValidation = params.skipTotalsValidation === true;

  // Settings determine tax mode; the payment path reads them outside the
  // DB transaction (same as process-payment).
  let taxMode: 'inclusive' | 'exclusive' | 'none' = 'exclusive';
  try {
    const settings = await db.settings.findFirst();
    taxMode = (settings?.taxMode || 'exclusive') as 'inclusive' | 'exclusive' | 'none';
  } catch (_settingsError) {
    logError('Failed to fetch settings for tax mode', { correlationId });
  }

  // Recalculate and validate totals with the canonical per-line tax math
  if (discount !== undefined && discount !== null && discount < 0) {
    throw new TransactionError('Discount cannot be negative', 'NEGATIVE_DISCOUNT');
  }
  if (tip !== undefined && tip !== null && (!Number.isFinite(Number(tip)) || Number(tip) < 0)) {
    throw new TransactionError('Tip cannot be negative', 'NEGATIVE_TIP');
  }
  const discountAmount = discount || 0;

  type LineCalc = {
    taxRate: number;
    lineTotal: number;
    taxableAmount: number;
    taxAmount: number;
  };
  const lineCalcs: LineCalc[] = [];
  let calculatedSubtotal = 0;
  let calculatedTax = 0;
  let preDiscountLinesTotal = 0;
  for (const item of items) {
    // Contract: clients normalize absent rates to 0 (OrderContext.tsx does
    // Number(...) || 0), so a missing/null rate means zero VAT here — legacy
    // check.items rows stored without the field must still pay cleanly
    // (a 22% default would mismatch the client-sent tax and 422 the payment).
    // The 22% default lives only in the document services (receiptService.ts,
    // paymentModalReceiptService.ts). A PRESENT rate must be a fraction, not
    // percent units (10 would otherwise compute 1000% tax) — only enforced
    // when the rate actually computes: taxMode 'none' ignores it entirely
    // (computeLineTax returns tax 0 regardless), and explicit 0 is a
    // legitimate zero-VAT value (taxRateUtils.ts getEffectiveTaxRate falls
    // back to 0).
    const taxRate = item.effectiveTaxRate ?? 0;
    if (taxMode !== 'none' &&
        (typeof taxRate !== 'number' || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1)) {
      throw new TransactionError(
        `Invalid effectiveTaxRate for "${item.name}": must be a fraction between 0 and 1 (e.g. 0.22 for 22%), not percent units.`,
        'INVALID_TAX_RATE'
      );
    }
    const line = computeLineTax(item.price, item.quantity, taxRate, taxMode);
    lineCalcs.push({ taxRate, lineTotal: line.lineTotal, taxableAmount: line.taxableAmount, taxAmount: line.taxAmount });
    calculatedSubtotal = addMoney(calculatedSubtotal, line.taxableAmount);
    calculatedTax = addMoney(calculatedTax, line.taxAmount);
    preDiscountLinesTotal = addMoney(preDiscountLinesTotal, line.lineTotal);
  }

  const subtotalDifference = Math.abs(subtractMoney(subtotal || 0, calculatedSubtotal));
  if (!skipTotalsValidation && subtotalDifference > 0.01) {
    throw new TransactionError(
      `Subtotal mismatch: expected ${formatMoney(calculatedSubtotal)}, received ${formatMoney(subtotal || 0)}`,
      'SUBTOTAL_MISMATCH'
    );
  }

  const clientTax = tax || 0;
  // The ±0.01 check validates the UNDISCOUNTED split the client sends; the
  // server-computed tax below is authoritative for the stored values.
  const taxDifference = Math.abs(subtractMoney(clientTax, calculatedTax));
  if (!skipTotalsValidation && taxDifference > 0.01) {
    throw new TransactionError(
      `Tax mismatch: expected ${formatMoney(calculatedTax)}, received ${formatMoney(clientTax)}`,
      'TAX_MISMATCH'
    );
  }

  // Discount-aware VAT split (Issue 5): scale each line by the order-level
  // discount factor BEFORE computing tax, so the STORED subtotal/tax reflect
  // the amount actually paid and the printed breakdowns (which read the
  // factor from the stored item lines — see calculateTaxBreakdown) match.
  // The client subtotal/tax checks above intentionally compare against the
  // UNDISCOUNTED values: that is what clients send and compute.
  // Factor as plain float — divideMoney would round the ratio to 2dp.
  const discountFactor =
    discountAmount > 0 && preDiscountLinesTotal > 0
      ? Math.max(0, 1 - discountAmount / preDiscountLinesTotal) // discount ≥ total → complimentary: nothing paid, no VAT
      : 1;
  let paidSubtotal = 0;
  let paidTax = 0;
  if (discountFactor === 1) {
    for (const line of lineCalcs) {
      paidSubtotal = addMoney(paidSubtotal, line.taxableAmount);
      paidTax = addMoney(paidTax, line.taxAmount);
    }
  } else {
    // Largest-takes-remainder allocation of the paid line totals (audit 13):
    // rounding each factor-scaled line independently leaks a residual cent
    // (Σlines 29.94 vs paid 29.95), so allocate over the line gross totals
    // targeting preDiscountLinesTotal − discountAmount exactly. Exclusive
    // mode: lineTotal is NET, the allocation splits the paid net and VAT is
    // re-derived per line — total = subtotal + tax + tip stays exact.
    // Math.max guards the complimentary case (discount ≥ total → factor 0,
    // target would go negative).
    const paidLines = allocateLineTotals(
      lineCalcs.map(line => multiplyMoney(line.lineTotal, discountFactor)),
      Math.max(0, subtractMoney(preDiscountLinesTotal, discountAmount))
    );
    for (let i = 0; i < lineCalcs.length; i++) {
      const split = splitLineTax(paidLines[i], lineCalcs[i].taxRate, taxMode);
      paidSubtotal = addMoney(paidSubtotal, split.taxableAmount);
      paidTax = addMoney(paidTax, split.taxAmount);
    }
  }

  // Total DERIVES from the paid split (same numbers the receipt prints):
  // subtotal + tax + tip === total exactly for every tax mode, including
  // exclusive with a discount (VAT is recomputed on the discounted base).
  const finalTotal = roundMoney(addMoney(addMoney(paidSubtotal, paidTax), tip || 0));
  // Complimentary only when NOTHING is owed: the discount wiped the lines and
  // there is no tip — with a tip the customer still pays it, so that sale is
  // 'completed' with total = tip.
  const finalStatus = finalTotal <= 0 && discountAmount > 0 ? 'complimentary' : 'completed';

  type IdempotentResult = { isDuplicate: true; transaction: PrismaTransaction } | PrismaTransaction;

  // Execute ALL operations in a single atomic transaction — the core's own
  // db.$transaction, or (externalTx) the CALLER's transaction, so the fiscal
  // transaction + stock decrement commit atomically with the caller's writes
  // (Prisma interactive transactions do not nest; a nested $transaction
  // would commit independently and break atomicity, e.g. split payment).
  const runCore = async (tx: Prisma.TransactionClient): Promise<IdempotentResult> => {
    // 0. Idempotency check - if key provided, check for existing transaction
    if (idempotencyKey) {
      const expirationCutoff = new Date(Date.now() - IDEMPOTENCY_KEY_EXPIRATION_MS);

      const existingTransaction = await tx.transaction.findFirst({
        where: {
          idempotencyKey,
          userId: authenticatedUserId, // SECURITY: Use authenticated user ID (A4.5)
          idempotencyCreatedAt: {
            gte: expirationCutoff // Only check keys within expiration window
          }
        }
      });

      if (existingTransaction) {
        // Log idempotent replay for audit purposes
        logInfo('Idempotent replay detected', {
          correlationId,
          idempotencyKey,
          transactionId: existingTransaction.id,
          originalCreatedAt: existingTransaction.createdAt.toISOString(),
          userId: authenticatedUserId // SECURITY: Use authenticated user ID (A4.5)
        });

        return { isDuplicate: true, transaction: existingTransaction } as IdempotentResult;
      }
    }

    // 1. Calculate transaction costs (non-blocking - null if costs unavailable)
    let totalCost: number | null = null;
    let costCalculatedAt: Date | null = null;
    let grossMargin: number | null = null;
    let marginPercent: number | null = null;
    // Per-variant FIFO queue: one cost entry per calculateTransactionCost line,
    // so duplicate-variant lines each get their own costs (same pattern as
    // analyticsService.parseTransactionItems on the read side).
    const itemCostMap = new Map<number, Array<{ unitCost: number | null; totalCost: number | null }>>();

    try {
      const costInput = items.map(item => ({
        variantId: item.variantId,
        quantity: item.quantity,
      }));
      const costResult = await calculateTransactionCost(costInput);

      // Build per-variant cost lookup for TransactionItem records
      for (const itemCost of costResult.items) {
        const queue = itemCostMap.get(itemCost.variantId);
        const entry = {
          unitCost: itemCost.unitCost,
          totalCost: itemCost.totalCost,
        };
        if (queue) {
          queue.push(entry);
        } else {
          itemCostMap.set(itemCost.variantId, [entry]);
        }
      }

      if (costResult.totalCost !== null && costResult.hasAllCosts) {
        totalCost = roundMoney(costResult.totalCost);
        costCalculatedAt = new Date();

        // Calculate gross margin: PAID subtotal - totalCost. transaction.subtotal
        // stores the DISCOUNTED paid subtotal (paidSubtotal), so the revenue leg
        // must match it — pre-discount calculatedSubtotal would overstate margin
        // on any order with an order-level discount (cost is undiscounted).
        grossMargin = subtractMoney(paidSubtotal, totalCost);

        // Calculate margin percentage: (grossMargin / paidSubtotal) * 100.
        // Plain float division — divideMoney pre-rounded the ratio to 2dp,
        // collapsing marginPercent to whole percents (0.3335 → 33%).
        // paidSubtotal === 0 (complimentary orders) keeps marginPercent null,
        // matching the void path which nulls these fields.
        if (paidSubtotal > 0) {
          marginPercent = roundMoney((grossMargin / paidSubtotal) * 100);
        }

        logDebug('Transaction cost calculated', {
          correlationId,
          totalCost,
          grossMargin,
          marginPercent,
          itemCount: items.length,
        });
      } else {
        logDebug('Transaction cost calculation incomplete - missing cost data', {
          correlationId,
          hasAllCosts: costResult.hasAllCosts,
          itemCount: items.length,
        });
      }
    } catch (costError) {
      logError('Cost calculation failed - transaction proceeding without cost data', {
        correlationId,
        error: costError instanceof Error ? costError.message : 'Unknown error',
      });
    }

    // 2. Collect stock consumptions INSIDE transaction to prevent race conditions
    //    AND build ledger rows for the consumption ledger AND build product/variant name map
    const consumptions = new Map<string, number>();
    const ledgerRows: Array<{
      stockItemId: string;
      variantId: number;
      productId: number;
      quantity: number;
      productName: string;
      variantName: string;
      stockItemName: string;
      categoryId: number;
      categoryName: string;
      estimated: boolean;
    }> = [];
    const productVariantNames = new Map<number, { productName: string; variantName: string; categoryId: number; categoryName: string }>();

    for (const item of items) {
      const product = await tx.product.findUnique({
        where: { id: item.productId },
        include: {
          variants: {
            where: { id: item.variantId },
            include: { stockConsumption: { include: { stockItem: true } } }
          },
          category: true
        }
      });

      // Fail closed: an unresolvable product/variant (non-existent or
      // another tenant's id) must never store the client-sent price.
      if (!product || !product.variants[0]) {
        throw new TransactionError(
          `Product not found or inaccessible for item "${item.name}" (productId ${item.productId}, variantId ${item.variantId}). Refresh products and retry.`,
          'PRICE_MISMATCH'
        );
      }

      // Server-side price/quantity validation: client values were previously
      // trusted for the whole computation (arbitrary-total sale possible)
      if (product && product.variants[0]) {
        const variant = product.variants[0];
        const dbPrice = decimalToNumber(variant.price);
        const clientPrice = Number(item.price);
        const priceMismatch = Math.abs(subtractMoney(clientPrice, dbPrice));
        if (priceMismatch > 0.01) {
          throw new TransactionError(
            `Price mismatch for "${product.name} (${variant.name})": expected ${formatMoney(dbPrice)}, received ${formatMoney(clientPrice)}. Refresh products and retry.`,
            'PRICE_MISMATCH'
          );
        }
        if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
          throw new TransactionError(
            `Invalid quantity for "${product.name} (${variant.name})": must be a positive integer.`,
            'INVALID_QUANTITY'
          );
        }
      }

      if (product && product.variants[0]) {
        const variant = product.variants[0];

        // Store product/variant names for C3 fix (TransactionItem creation)
        productVariantNames.set(variant.id, {
          productName: product.name,
          variantName: variant.name,
          categoryId: product.categoryId,
          categoryName: product.category.name
        });

        for (const sc of variant.stockConsumption) {
          const currentQty = consumptions.get(sc.stockItemId) || 0;
          const consumedQty = sc.quantity * item.quantity;
          consumptions.set(sc.stockItemId, currentQty + consumedQty);

          // Push ledger row data (transactionId will be set after transaction.create)
          ledgerRows.push({
            stockItemId: sc.stockItemId,
            variantId: variant.id,
            productId: product.id,
            quantity: consumedQty,
            productName: product.name,
            variantName: variant.name,
            stockItemName: sc.stockItem.name,
            categoryId: product.categoryId,
            categoryName: product.category.name,
            estimated: false
          });
        }
      }
    }

    // 3. Create the transaction with idempotency key and cost data.
    //    Stored subtotal/tax are the DISCOUNTED split actually paid; each
    //    item line carries the server-computed discountFactor so document
    //    tax breakdowns replicate the same split (client-supplied values
    //    of that field, if any, are overwritten here).
    const transaction = await tx.transaction.create({
      data: {
        tenantId: getTenantContext(),
        items: items.map(item => ({ ...item, discountFactor })) as any,
        subtotal: paidSubtotal,
        tax: paidTax,
        tip: tip || 0,
        total: finalTotal,
        discount: discountAmount,
        discountReason: discountReason || null,
        status: finalStatus,
        paymentMethod,
        userId: authenticatedUserId,
        userName: authenticatedUserName,
        tillId,
        tillName,
        idempotencyKey: idempotencyKey || null,
        idempotencyCreatedAt: idempotencyKey ? new Date() : null,
        totalCost: totalCost !== null ? totalCost : 0,
        costCalculatedAt,
        grossMargin: grossMargin !== null ? grossMargin : null,
        marginPercent: marginPercent !== null ? marginPercent : null,
        createdAt: new Date()
      }
    });

    // 3a. Write ledger rows after transaction.create (using the transaction.id)
    if (ledgerRows.length > 0) {
      await tx.stockConsumptionLedger.createMany({
        data: ledgerRows.map(row => ({
          ...row,
          transactionId: transaction.id,
          tenantId: getTenantContext()
        }))
      });
    }

    // 3b. Create relational TransactionItem records for queryability and integrity
    await tx.transactionItem.createMany({
      data: items.map((item: { productId: number; variantId: number; name: string; price: number; quantity: number; effectiveTaxRate?: number }) => {
        // Consume the next cost line for this variant (FIFO) so duplicate-variant
        // lines each get their own per-line costs instead of the last line's.
        const itemCost = itemCostMap.get(item.variantId)?.shift();
        const names = productVariantNames.get(item.variantId);
        return {
          tenantId: getTenantContext(),
          transactionId: transaction.id,
          productId: item.productId,
          variantId: item.variantId,
          productName: names?.productName || item.name,
          variantName: names?.variantName || item.name,
          price: item.price,
          quantity: item.quantity,
          effectiveTaxRate: item.effectiveTaxRate ?? null,
          unitCost: itemCost?.unitCost ?? null,
          totalCost: itemCost?.totalCost ?? null,
        };
      }),
    });

    // 3c. Create audit log for transaction creation
    await tx.transactionAuditLog.create({
      data: {
        tenantId: getTenantContext(),
        transactionId: transaction.id,
        action: 'create',
        newValues: {
          subtotal: paidSubtotal,
          tax: paidTax,
          tip: tip || 0,
          total: finalTotal,
          discount: discountAmount,
          paymentMethod,
          itemCount: items.length,
          totalCost: totalCost ?? 0,
        },
        userId: authenticatedUserId,
        userName: authenticatedUserName,
        ipAddress: ipAddress || null,
        userAgent: userAgent || null,
      },
    });

    // 4. Decrement stock levels (if any consumptions)
    if (consumptions.size > 0) {
      for (const [stockItemId, quantity] of consumptions) {
        const updateResult = await tx.stockItem.updateMany({
          where: {
            id: stockItemId,
            quantity: { gte: quantity }
          },
          data: { quantity: { decrement: quantity } }
        });
        if (updateResult.count === 0) {
          // Either stock item doesn't exist or insufficient quantity
          const stockItem = await tx.stockItem.findUnique({ where: { id: stockItemId } });
          if (!stockItem) {
            throw new TransactionError(`Stock item ${stockItemId} not found`, 'STOCK_NOT_FOUND');
          }
          throw new TransactionError(
            `Insufficient stock for ${stockItem.name}: available ${stockItem.quantity}, requested ${quantity}`,
            'INSUFFICIENT_STOCK'
          );
        }
      }
    }

    // 5. Complete order session with version-based optimistic locking
    const activeSession = await tx.orderSession.findFirst({
      where: { userId: authenticatedUserId, status: 'active' } // SECURITY: Use authenticated user ID (A4.5)
    });
    if (activeSession) {
      const sessionResult = await tx.orderSession.updateMany({
        where: { id: activeSession.id, version: activeSession.version },
        data: { status: 'completed', updatedAt: new Date(), version: { increment: 1 } }
      });
      if (sessionResult.count === 0) {
        throw new TransactionError('Order session conflict', 'CONFLICT');
      }
    }

    // 6. Settle the open tab against the items actually paid.
    //    Tabs are now independent of tables — no table-status side effect here.
    //    Split-friendly semantics (audit 15, parent-amended): decrement the
    //    paid lines from the tab and delete only when nothing remains. The FE
    //    sends activeTabId on EVERY process-payment incl. split parts, so a
    //    partial payment must keep the tab open (the old code deleted it and
    //    silently dropped the unpaid lines). A tab that no longer exists
    //    stays a no-op (same catch semantics as before).
    if (activeTabId) {
      const tab = await tx.tab.findUnique({ where: { id: activeTabId } });
      if (tab) {
        const tabItems: OrderItem[] = safeJsonParse(tab.items, [], { id: String(tab.id), field: 'items' });
        (items as OrderItem[]).forEach(paid => {
          const idx = tabItems.findIndex(i => i.id === paid.id);
          if (idx > -1) tabItems[idx].quantity -= paid.quantity;
        });
        const remaining = tabItems.filter(i => i.quantity > 0);
        if (remaining.length === 0) {
          await tx.tab.delete({ where: { id: activeTabId } }).catch((err: Error) => {
            logDebug('Tab deletion skipped (may not exist)', { activeTabId, error: err.message, correlationId });
          });
        } else {
          await tx.tab.update({
            where: { id: activeTabId },
            data: { items: remaining as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
          });
        }
      } else {
        logDebug('Tab deletion skipped (may not exist)', { activeTabId, correlationId });
      }
    }

    // 7. Close the table check if this payment settled it, then recompute the
    //    table's aggregate status (frees the table when it was the last check).
    //    The check is DELETED on payment (mirroring how tabs are deleted above)
    //    so settled checks don't accumulate as unbounded 'paid' rows.
    if (activeTableCheckId) {
      const check = await tx.tableCheck.findUnique({
        where: { id: activeTableCheckId },
        select: { id: true, tableId: true },
      }).catch((err: Error) => {
        logDebug('Check lookup skipped (may not exist)', { activeTableCheckId, error: err.message, correlationId });
        return null;
      });

      if (check) {
        await tx.tableCheck.delete({ where: { id: activeTableCheckId } });
        await recomputeTableStatus(tx, check.tableId);
      }
    }

    return transaction as IdempotentResult;
  };

  // Lost a race with a concurrent payment using the same idempotencyKey
  // (Transaction.idempotencyKey is @unique): the pre-check findFirst can't
  // see an uncommitted winner. Confirm via the ROOT client (no expiration
  // filter — an expired key still replays its original transaction) that a
  // committed winner exists, then:
  //   - Own-tx mode (process-payment): our transaction already rolled back,
  //     so report the winner as an idempotent replay here — same P2002
  //     pattern as receiptService/paymentModalReceiptService.
  //   - externalTx mode (tableChecks pay): the P2002 surfaced from inside
  //     the CALLER's interactive transaction, which aborts either way —
  //     resolving here is dead code (the caller's next tx use throws).
  //     Instead rethrow a typed IdempotentRaceError; the caller catches it
  //     OUTSIDE its $transaction and builds the replay itself. With no
  //     committed winner (race still in flight) rethrow the original P2002.
  const recoverIdempotencyRace = async (error: unknown): Promise<IdempotentResult> => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && idempotencyKey) {
      const existing = await db.transaction.findFirst({
        where: {
          idempotencyKey,
          userId: authenticatedUserId,
        },
      });
      if (existing) {
        if (externalTx) {
          throw new IdempotentRaceError(idempotencyKey, authenticatedUserId);
        }
        logInfo('Idempotent replay detected via P2002 catch', {
          correlationId,
          idempotencyKey,
          transactionId: existing.id,
          userId: authenticatedUserId,
        });
        return { isDuplicate: true, transaction: existing };
      }
    }
    throw error;
  };

  const result: IdempotentResult = externalTx
    ? await runCore(externalTx).catch(recoverIdempotencyRace)
    : await db.$transaction(runCore).catch(recoverIdempotencyRace);

  // Handle the result - check if it's a duplicate or new transaction
  const isDuplicate = 'isDuplicate' in result && result.isDuplicate;
  // Extract the actual transaction object - TypeScript needs explicit type assertion
  const transaction: PrismaTransaction = isDuplicate
    ? (result as { isDuplicate: true; transaction: PrismaTransaction }).transaction
    : result as PrismaTransaction;

  // Log payment success — AUDIT only after the money is durable. In
  // externalTx mode this core returns BEFORE the caller's transaction
  // commits, so logging here would claim a PROCESSED payment that a later
  // rollback (tableCheck.update / recomputeTableStatus / commit failure)
  // erases. The caller logs it after its own $transaction resolves (see the
  // table-checks pay endpoint); own-tx mode is already post-commit.
  if (!externalTx) {
    logPaymentEvent('PROCESSED', finalTotal, 'EUR', true, {
      orderId: transaction.id,
      paymentMethod,
      itemCount: items.length,
      correlationId,
      idempotentReplay: isDuplicate || undefined,
    });
  }

  // Document issuance is POST-COMMIT: the receipt/invoice services read the
  // settled transaction via the root client, which cannot see uncommitted
  // writes. With externalTx the caller's transaction has not committed yet,
  // so defer to the caller — it must invoke issueTransactionDocuments after
  // its own transaction resolves (see the table-checks pay endpoint).
  if (externalTx) {
    return { transaction, isDuplicate };
  }

  const { receipt: receiptResult, invoice: invoiceResult, documentError } =
    await issueTransactionDocuments({
      transaction,
      isDuplicate,
      documentChoice,
      invoiceCustomerId,
      customerEmail,
      userId: authenticatedUserId,
      correlationId,
    });

  return { transaction, isDuplicate, receipt: receiptResult, invoice: invoiceResult, documentError };
}

// POST /api/transactions/process-payment - Atomic payment processing
// This endpoint handles the entire payment flow in a single database transaction:
// 1. Calculate transaction costs
// 2. Create transaction record (with cost data)
// 3. Decrement stock levels
// 4. Complete order session
// 5. Delete tab (if exists)
// 6. Update table status (if exists)
// If ANY step fails, ALL changes are rolled back
transactionsRouter.post('/process-payment', authenticateToken, requireRole(['ADMIN', 'CASHIER']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  const correlationId = (req as any).correlationId;

  try {
    // The admin on/off switch for issuing documents (receipt or invoice) from
    // the payment modal must also hold server-side: the frontend hides the
    // whole document section when it is off, and any API client bypassing that
    // must be rejected the same way
    let allowReceiptFromPaymentModal = true;
    try {
      const settings = await db.settings.findFirst();
      allowReceiptFromPaymentModal = settings?.allowReceiptFromPaymentModal ?? true;
    } catch (_settingsError) {
      logError('Failed to fetch settings', { correlationId });
    }

    // Extract and validate idempotency key
    const { idempotencyKey: rawIdempotencyKey, issueReceipt, issueDocument, invoiceCustomerId, customerEmail: rawCustomerEmail, ...paymentData } = req.body;
    const idempotencyKey = validateIdempotencyKey(rawIdempotencyKey);

    // Optional email for auto-sending the receipt issued from the payment modal
    const customerEmail = typeof rawCustomerEmail === 'string' ? rawCustomerEmail.trim() : undefined;

    // issueDocument ('receipt' | 'invoice' | 'none') takes precedence over the
    // legacy issueReceipt boolean; normalize to a single choice up front.
    const documentChoice: 'receipt' | 'invoice' | 'none' =
      issueDocument === 'receipt' || issueDocument === 'invoice' || issueDocument === 'none'
        ? issueDocument
        : issueReceipt
          ? 'receipt'
          : 'none';

    if (documentChoice !== 'none' && !allowReceiptFromPaymentModal) {
      return res.status(403).json({ error: t('errors:transactions.receiptFromPaymentModalDisabled') });
    }

    if (documentChoice === 'invoice') {
      if (!invoiceCustomerId || !Number.isInteger(invoiceCustomerId) || invoiceCustomerId <= 0) {
        return res.status(400).json({ error: t('invoices.customerIdRequired') });
      }

      const customer = await db.customer.findFirst({
        where: { id: invoiceCustomerId, deletedAt: null },
        select: { id: true },
      });

      if (!customer) {
        return res.status(400).json({ error: t('invoices.customerNotFound') });
      }
    }

    if (!idempotencyKey) {
      return res.status(400).json({ error: 'idempotencyKey is required and must be a valid string (8-128 alphanumeric characters, hyphens, or underscores)' });
    }

    const {
      items,
      subtotal,
      tax,
      tip,
      paymentMethod,
      userId: _userId,
      userName: _userName,
      tillId,
      tillName,
      discount,
      discountReason,
      activeTabId,
      activeTableCheckId
    } = paymentData;

    // Validate required fields
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: t('errors:transactions.itemsMustBeArray') });
    }

    if (!tillId) {
      return res.status(400).json({ error: t('errors:transactions.missingTillId') });
    }

    // SECURITY FIX: Use authenticated user from JWT token instead of request body
    // This prevents user impersonation attacks (A4.5)
    const authenticatedUserId = req.user?.id;
    const authenticatedUserName = req.user?.username;

    if (!authenticatedUserId || !authenticatedUserName) {
      return res.status(401).json({ error: t('errors:transactions.userNotAuthenticated') });
    }

    // SECURITY FIX: Validate that tillId exists and tillName matches (A4.4)
    const till = await db.till.findUnique({ where: { id: tillId } });
    if (!till) {
      return res.status(400).json({ error: t('errors:transactions.invalidTillReference') });
    }
    if (till.name !== tillName) {
      return res.status(400).json({ error: t('errors:transactions.tillNameMismatch') });
    }

    // Validate all items have required properties
    for (const item of items) {
      if (!item.name || typeof item.name !== 'string' || item.name.trim() === '') {
        return res.status(400).json({ error: t('errors:transactions.itemNameRequired') });
      }
      if (!item.id || !item.variantId || !item.productId || typeof item.price !== 'number' || typeof item.quantity !== 'number') {
        return res.status(400).json({ error: t('errors:transactions.itemInvalidProperties') });
      }
    }

    // Atomic core: totals validation, idempotency, transaction + stock +
    // ledger + session/tab/check handling, then receipt/invoice issuance.
    const { transaction, isDuplicate, receipt: receiptResult, invoice: invoiceResult, documentError } =
      await createTransactionCore({
        items, subtotal, tax, tip, paymentMethod, discount, discountReason,
        tillId, tillName, idempotencyKey,
        userId: authenticatedUserId, userName: authenticatedUserName,
        activeTabId, activeTableCheckId, documentChoice, invoiceCustomerId, customerEmail,
        ipAddress: req.ip || null,
        userAgent: (req.headers['user-agent'] as string) || null,
        correlationId,
      });

    // Set appropriate response headers for idempotent replays
    if (isDuplicate) {
      res.setHeader('X-Idempotent-Replay', 'true');
      res.setHeader('X-Original-Timestamp', transaction.createdAt.toISOString());
    }

    // Return the transaction with converted decimals
    // Use 200 for idempotent replays, 201 for new transactions
    const statusCode = isDuplicate ? 200 : 201;
    res.status(statusCode).json({
      ...transaction,
      subtotal: decimalToNumber(transaction.subtotal),
      tax: decimalToNumber(transaction.tax),
      tip: decimalToNumber(transaction.tip),
      total: decimalToNumber(transaction.total),
      discount: decimalToNumber(transaction.discount),
      receipt: receiptResult,
      invoice: invoiceResult,
      documentError,
      _meta: isDuplicate ? { idempotent: true } : undefined,
    });

  } catch (error) {
    logPaymentEvent('FAILED', req.body?.total || 0, 'EUR', false, {
      orderId: 'failed',
      reason: error instanceof Error ? error.message : 'Unknown error',
      correlationId,
    });

    logError(error instanceof Error ? error : 'Atomic payment processing failed', { correlationId });

    // If it's a known error type, return appropriate status
    if (error instanceof TransactionError) {
      // 409-class: state conflicts the client resolves by re-syncing —
      // concurrent payment or a tab that still has unpaid lines.
      if (error.code === 'CONFLICT' || error.code === 'TAB_NOT_SETTLED') {
        return res.status(409).json({
          error: t('errors:transactions.paymentConflict'),
          code: error.code,
          details: error.message
        });
      }
      if (error.code === 'INSUFFICIENT_STOCK' || error.code === 'STOCK_NOT_FOUND') {
        return res.status(400).json({ error: error.message });
      }
      // Client-supplied price/quantity/total failed server-side validation —
      // a 400, not a 500, so the UI can prompt a product refresh
      if (error.code === 'PRICE_MISMATCH' || error.code === 'INVALID_QUANTITY' ||
          error.code === 'SUBTOTAL_MISMATCH' || error.code === 'TAX_MISMATCH' ||
          error.code === 'INVALID_TAX_RATE' || error.code === 'NEGATIVE_DISCOUNT' ||
          error.code === 'NEGATIVE_TIP') {
        return res.status(400).json({ error: error.message, code: error.code });
      }
    }

    res.status(500).json({ error: t('errors:transactions.createFailed') });
  }
});

// GET /api/transactions/reconcile - Reconcile transactions with stock levels (MUST be before /:id route)
transactionsRouter.get('/reconcile', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Get all non-voided transactions (completed and complimentary)
    const transactions = await db.transaction.findMany({
      where: { status: { in: ['completed', 'complimentary'] } },
      orderBy: { createdAt: 'desc' }
    });
    
    // Get all product variants with stock consumption
    const variants = await db.productVariant.findMany({
      include: {
        stockConsumption: true,
        product: true
      }
    });
    
    // Build stock consumption map: stockItemId -> total consumed
    const stockConsumptionMap = new Map<string, number>();
    
    for (const variant of variants) {
      for (const consumption of variant.stockConsumption) {
        const current = stockConsumptionMap.get(consumption.stockItemId) || 0;
        stockConsumptionMap.set(consumption.stockItemId, current + consumption.quantity);
      }
    }
    
    // Get all stock items
    const stockItems = await db.stockItem.findMany();
    const stockItemMap = new Map(stockItems.map(item => [item.id, item]));
    
    // Calculate expected vs actual stock
    const reconciliationResults = {
      totalTransactions: transactions.length,
      totalRevenue: 0,
      totalTips: 0,
      totalTax: 0,
      stockItems: [] as {
        stockItemId: string;
        name: string;
        currentQuantity: number;
        totalConsumedFromVariants: number;
        status: 'OK' | 'WARNING' | 'ERROR';
        notes: string;
      }[]
    };
    
    // Sum up transaction totals (cent-exact to avoid float drift)
    for (const tx of transactions) {
      reconciliationResults.totalRevenue = addMoney(reconciliationResults.totalRevenue, decimalToNumber(tx.total));
      reconciliationResults.totalTips = addMoney(reconciliationResults.totalTips, decimalToNumber(tx.tip));
      reconciliationResults.totalTax = addMoney(reconciliationResults.totalTax, decimalToNumber(tx.tax));
    }
    
    // Check each stock item
    for (const [stockItemId, consumedQuantity] of stockConsumptionMap) {
      const stockItem = stockItemMap.get(stockItemId);
      
      if (stockItem) {
        // This is just tracking what was configured to be consumed
        // We can't know the original quantity, so we mark as WARNING
        reconciliationResults.stockItems.push({
          stockItemId,
          name: stockItem.name,
          currentQuantity: stockItem.quantity,
          totalConsumedFromVariants: consumedQuantity,
          status: 'WARNING',
          notes: 'Current quantity shown. Original quantity unknown - manual verification recommended.'
        });
      } else {
        reconciliationResults.stockItems.push({
          stockItemId,
          name: 'Unknown (orphaned)',
          currentQuantity: 0,
          totalConsumedFromVariants: consumedQuantity,
          status: 'ERROR',
          notes: 'Stock item no longer exists but is referenced by product variants'
        });
      }
    }
    
    // Add stock items that have no consumption at all (potential unused stock)
    for (const stockItem of stockItems) {
      if (!stockConsumptionMap.has(stockItem.id)) {
        reconciliationResults.stockItems.push({
          stockItemId: stockItem.id,
          name: stockItem.name,
          currentQuantity: stockItem.quantity,
          totalConsumedFromVariants: 0,
          status: 'OK',
          notes: 'No consumption configured for this stock item'
        });
      }
    }
    
    res.json(reconciliationResults);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error reconciling data', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:transactions.dataReconciliationFailed') });
  }
});

// GET /api/transactions/:id/consumption - Get inventory consumption for a transaction (MUST be before /:id route)
transactionsRouter.get('/:id/consumption', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  const correlationId = (req as any).correlationId;

  try {
    const { id } = req.params;
    const transactionId = Number(id);

    const transaction = await db.transaction.findUnique({
      where: { id: transactionId },
      select: {
        id: true,
        status: true,
        items: true,
      },
    });

    if (!transaction) {
      return res.status(404).json({ error: t('errors:transactions.notFound') });
    }

    const items = safeJsonParse(transaction.items, [], { id: String(transaction.id), field: 'items' });

    const consumed = await db.stockConsumptionLedger.findMany({
      where: { transactionId },
      orderBy: { stockItemName: 'asc' },
    });

    const totalConsumed = consumed.reduce((sum: number, row: any) => sum + row.quantity, 0);

    const variantIds = items.map((item: any) => item.variantId).filter((id: number) => id);
    const currentConsumption: any[] = await db.stockConsumption.findMany({
      where: { variantId: { in: variantIds } },
      include: {
        stockItem: true,
      },
    });

    const expectedMap = new Map<string, number>();
    const typedItems: any[] = items;
    for (const item of typedItems) {
      const itemConsumption = currentConsumption.filter((sc: any) => sc.variantId === item.variantId);
      if (itemConsumption.length > 0) {
        for (const sc of itemConsumption as any[]) {
          const current = expectedMap.get(sc.stockItemId) || 0;
          expectedMap.set(sc.stockItemId, current + sc.quantity * item.quantity);
        }
      }
    }

    const expected = Array.from(expectedMap.entries()).map(([stockItemId, quantity]) => {
      const stockItem = currentConsumption.find((sc: any) => sc.stockItemId === stockItemId);
      return {
        stockItemId,
        stockItemName: stockItem?.stockItem.name || 'Unknown',
        quantity,
      };
    });

    const consumedMap = new Map<string, typeof consumed[0]>();
    for (const c of consumed) {
      consumedMap.set(`${c.variantId}:${c.stockItemId}`, c);
    }

    const itemFlags = items.map((item: any) => {
      const itemConsumption = currentConsumption.filter(sc => sc.variantId === item.variantId);
      const hasRecipe = itemConsumption.length > 0;
      const ledgerForItem = consumed.filter((c: any) => c.variantId === item.variantId);
      const deducted = ledgerForItem.length > 0;
      return {
        productName: item.name || 'Unknown',
        variantName: item.variantName || 'Unknown',
        hasRecipe,
        deducted,
      };
    });

    const issues: string[] = [];

    const anyItemHasRecipeNow = items.some((item: any) => {
      const itemConsumption = currentConsumption.filter(sc => sc.variantId === item.variantId);
      return itemConsumption.length > 0;
    });

  if (consumed.length === 0) {
    if (anyItemHasRecipeNow) {
      for (const item of items) {
        const itemConsumption = currentConsumption.filter((sc: any) => sc.variantId === (item as any).variantId);
        if ((itemConsumption as any[]).length > 0) {
          issues.push(`recipe_item_zero_deduction:${(item as any).name}`);
        }
      }
    } else {
      issues.push('none_no_recipe');
    }
  }

    const orphanedRefs = consumed.filter((c: any) => !c.stockItem);
    if (orphanedRefs.length > 0) {
      issues.push('orphaned_reference');
    }

    let verdict: 'ok' | 'none_no_recipe' | 'review';
    if (issues.includes('none_no_recipe') && issues.length === 1) {
      verdict = 'none_no_recipe';
    } else if (issues.length === 0) {
      verdict = 'ok';
    } else {
      verdict = 'review';
    }

    res.json({
      transactionId,
      status: transaction.status,
      consumed: consumed.map(c => ({
        stockItemId: c.stockItemId,
        stockItemName: c.stockItemName,
        quantity: c.quantity,
        variantName: c.variantName,
        productName: c.productName,
        estimated: c.estimated,
      })),
      totalConsumed,
      expected,
      itemFlags,
      verdict,
      issues,
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching transaction consumption', {
      correlationId,
    });
    res.status(500).json({ error: t('errors:transactions.fetchConsumptionFailed') });
  }
});


// GET /api/transactions/inventory-audit - Audit transactions for inventory issues (MUST be before /:id route)
transactionsRouter.get('/inventory-audit', authenticateToken, requireRole(['ADMIN']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  const correlationId = (req as any).correlationId;

  try {
    const { from, to } = req.query;

    const dateFilter: any = {};
    if (from) {
      dateFilter.gte = new Date(from as string);
    }
    if (to) {
      // Date-only 'to' (YYYY-MM-DD) means end of that day; full timestamps pass through unchanged
      const toDate = new Date(to as string);
      if (/^\d{4}-\d{2}-\d{2}$/.test((to as string).trim())) {
        toDate.setHours(23, 59, 59, 999);
      }
      dateFilter.lte = toDate;
    }

    const transactions = await db.transaction.findMany({
      where: {
        status: { in: CONSUMED_TRANSACTION_STATUSES_MUTABLE },
        ...(Object.keys(dateFilter).length > 0 ? { createdAt: dateFilter } : {}),
      },
      select: {
        id: true,
        createdAt: true,
        status: true,
        userName: true,
        items: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const allLedgerRows = await db.stockConsumptionLedger.findMany({
      where: {
        transactionId: { in: transactions.map(t => t.id) },
      },
      include: {
        stockItem: true,
      },
    });

    const allStockConsumption = await db.stockConsumption.findMany({
      include: {
        stockItem: true,
      },
    });

    const ledgerByTransaction = new Map<number, typeof allLedgerRows>();
    for (const row of allLedgerRows) {
      const existing = ledgerByTransaction.get(row.transactionId) || [];
      existing.push(row);
      ledgerByTransaction.set(row.transactionId, existing);
    }

    const consumptionByVariant = new Map<number, typeof allStockConsumption>();
    for (const sc of allStockConsumption) {
      const existing = consumptionByVariant.get(sc.variantId) || [];
      existing.push(sc);
      consumptionByVariant.set(sc.variantId, existing);
    }

    const flagged: Array<{
      transactionId: number;
      createdAt: string;
      status: string;
      userName: string;
      issues: string[];
    }> = [];

    for (const transaction of transactions) {
    const items = safeJsonParse(transaction.items, [], { id: String(transaction.id), field: 'items' }) as any[];
      const ledgerRows = ledgerByTransaction.get(transaction.id) || [];

      const issues: string[] = [];

      const anyItemHasRecipeNow = items.some((item: any) => {
        const consumption = consumptionByVariant.get(item.variantId);
        return consumption && consumption.length > 0;
      });

      if (ledgerRows.length === 0) {
        if (!anyItemHasRecipeNow) {
          continue;
        } else {
          for (const item of items) {
            const consumption = consumptionByVariant.get(item.variantId);
            if (consumption && consumption.length > 0) {
              issues.push(`recipe_item_zero_deduction:${item.name}`);
            }
          }
        }
      }

      const orphanedRefs = ledgerRows.filter(row => !row.stockItem);
      if (orphanedRefs.length > 0) {
        issues.push('orphaned_reference');
      }

      for (const item of items) {
        const consumption = consumptionByVariant.get(item.variantId);
        if (!consumption || consumption.length === 0) {
          continue;
        }

        const ledgerForItem = ledgerRows.filter((row: any) => row.variantId === item.variantId);
        const expectedQty = consumption.reduce((sum: number, sc: any) => sum + sc.quantity * item.quantity, 0);
        const actualQty = ledgerForItem.reduce((sum: number, row: any) => sum + row.quantity, 0);

        if (expectedQty > 0 && actualQty === 0) {
          issues.push(`recipe_item_zero_deduction:${item.name}`);
        }
      }

      if (issues.length > 0) {
        flagged.push({
          transactionId: transaction.id,
          createdAt: transaction.createdAt.toISOString(),
          status: transaction.status,
          userName: transaction.userName || 'Unknown',
          issues,
        });
      }
    }

    res.json({
      totalScanned: transactions.length,
      flagged,
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error running inventory audit', {
      correlationId,
    });
    res.status(500).json({ error: t('errors:transactions.inventoryAuditFailed') });
  }
});

// GET /api/transactions - Get all transactions
transactionsRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const transactions = await db.transaction.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        receipts: {
          select: {
            id: true,
            receiptNumber: true,
            status: true,
            issuedAt: true
          }
        },
        invoices: {
          select: {
            id: true,
            invoiceNumber: true,
            status: true,
            issuedAt: true
          }
        }
      }
    });
    // Parse the items JSON string back to array and convert Decimal to number
    const transactionsWithParsedItems = transactions.map((transaction: PrismaTransaction & { receipts?: { id: number; receiptNumber: string; status: string; issuedAt: Date | null }[]; invoices?: { id: number; invoiceNumber: string; status: string; issuedAt: Date | null }[] }) => {
      const receipt = transaction.receipts && transaction.receipts.length > 0 ? transaction.receipts[0] : null;
      const invoice = transaction.invoices && transaction.invoices.length > 0 ? transaction.invoices[0] : null;
      return {
        ...transaction,
        subtotal: decimalToNumber(transaction.subtotal),
        tax: decimalToNumber(transaction.tax),
        tip: decimalToNumber(transaction.tip),
        total: decimalToNumber(transaction.total),
        discount: decimalToNumber(transaction.discount),
        items: safeJsonParse(transaction.items, [], { id: String(transaction.id), field: 'items' }),
        createdAt: transaction.createdAt.toISOString(),
        receipt: receipt ? {
          id: receipt.id,
          receiptNumber: receipt.receiptNumber,
          status: receipt.status,
          issuedAt: receipt.issuedAt?.toISOString() || null
        } : null,
        invoice: invoice ? {
          id: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          status: invoice.status,
          issuedAt: invoice.issuedAt?.toISOString() || null
        } : null
      };
    });
    res.json(transactionsWithParsedItems);
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:transactions.log.fetchError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:transactions.fetchFailed') });
  }
});

// GET /api/transactions/:id - Get a specific transaction
transactionsRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const transaction = await db.transaction.findUnique({
      where: { id: Number(id) }
    });
    
    if (!transaction) {
      return res.status(404).json({ error: t('errors:transactions.notFound') });
    }
    
    // Parse the items JSON string back to array and convert Decimal to number
    const transactionWithParsedItems = {
      ...transaction,
      subtotal: decimalToNumber(transaction.subtotal),
      tax: decimalToNumber(transaction.tax),
      tip: decimalToNumber(transaction.tip),
      total: decimalToNumber(transaction.total),
      discount: decimalToNumber(transaction.discount),
      items: safeJsonParse(transaction.items, [], { id: String(transaction.id), field: 'items' }),
      createdAt: transaction.createdAt.toISOString() // Ensure createdAt is in string format
    };
    
    res.json(transactionWithParsedItems);
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:transactions.log.fetchOneError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:transactions.fetchOneFailed') });
  }
});

// POST /:id/void - Void a transaction and restore stock
transactionsRouter.post(
  '/:id/void',
  authenticateToken,
  requireRole(['ADMIN']),
  async (req: Request, res: Response) => {
    const t = req.t.bind(req);
    const { id } = req.params;
    const { reason } = req.body;
    const authenticatedUserId = req.user?.id;
    const authenticatedUserName = req.user?.username;

    if (!reason || typeof reason !== 'string' || reason.trim() === '') {
      return res.status(400).json({ error: t('errors:transactions.voidReasonRequired') });
    }

    try {
      const result = await db.$transaction(async (tx: Prisma.TransactionClient) => {
        // 1. Fetch the transaction
        const transaction = await tx.transaction.findUnique({
          where: { id: Number(id) },
        });

        if (!transaction) {
          throw new Error(t('errors:transactions.notFoundCode'));
        }

        if (transaction.status === 'voided') {
          throw new Error(t('errors:transactions.alreadyVoidedCode'));
        }

        if (!CONSUMED_TRANSACTION_STATUSES.includes(transaction.status as any)) {
          throw new Error(t('errors:transactions.invalidStatusCode'));
        }

        // 1b. Atomically claim the void BEFORE any mutation. updateMany +
        // status filter is the gate against double-void under READ COMMITTED:
        // two concurrent voids can both pass the read guard above, but only
        // one flip matches a consumed status — the loser gets count 0 and
        // aborts before restoring stock or writing audit rows.
        const voidFlip = await tx.transaction.updateMany({
          where: {
            id: Number(id),
            status: { in: [...CONSUMED_TRANSACTION_STATUSES] },
          },
          data: {
            status: 'voided',
            voidedAt: new Date(),
            voidReason: reason.trim(),
            voidedBy: authenticatedUserId,
            totalCost: 0,
            grossMargin: null,
            marginPercent: null,
            costCalculatedAt: null,
          },
        });

        if (voidFlip.count === 0) {
          throw new Error(t('errors:transactions.alreadyVoidedCode'));
        }

        // 2. Parse the items JSON to determine what was sold
        const items = safeJsonParse<OrderItem[]>(transaction.items, [], {
          id: String(transaction.id),
          field: 'items',
        });

        // 3. Calculate stock restorations from the ledger (B2 fix)
        //    Fall back to legacy recipe-based restoration for pre-migration transactions
        const ledgerRows = await tx.stockConsumptionLedger.findMany({
          where: { transactionId: Number(id) },
        });

        const restorations = new Map<string, { name: string; quantity: number }>();

        if (ledgerRows.length > 0) {
          // Use ledger for restoration (accurate, recipe-independent)
          for (const row of ledgerRows) {
            const current = restorations.get(row.stockItemId) || { name: row.stockItemName, quantity: 0 };
            restorations.set(row.stockItemId, {
              name: row.stockItemName,
              quantity: current.quantity + row.quantity,
            });
          }
        } else {
          // Legacy fallback: re-derive from current recipe. This can restore
          // wrong quantities if recipes changed since the sale — so it only
          // runs when nothing was actually consumed (no consumable variants).
          // If any item mapped to a stock item, refuse: no trustworthy
          // snapshot exists to restore from.
          let consumed = false;
          for (const item of items) {
            if (!item.productId || !item.variantId) continue;

            const product = await tx.product.findUnique({
              where: { id: item.productId },
              include: {
                variants: {
                  where: { id: item.variantId },
                  include: { stockConsumption: true },
                },
              },
            });

            if (product && product.variants[0] && product.variants[0].stockConsumption.length > 0) {
              consumed = true;
              break;
            }
          }

          if (consumed) {
            throw new Error('VOID_REQUIRES_LEDGER_SNAPSHOT');
          }
        }

        // 4. Restore stock quantities and create adjustment records for audit trail
        for (const [stockItemId, restoration] of restorations) {
          const stockItem = await tx.stockItem.findUnique({
            where: { id: stockItemId },
          });

          if (stockItem) {
            restoration.name = stockItem.name;

            // Increment stock back
            await tx.stockItem.update({
              where: { id: stockItemId },
              data: { quantity: { increment: restoration.quantity } },
            });

            // Create linked stock adjustment for audit trail
            await tx.stockAdjustment.create({
              data: {
                tenantId: getTenantContext(),
                stockItemId,
                itemName: stockItem.name,
                quantity: restoration.quantity,
                reason: `Transaction #${id} voided: ${reason.trim()}`,
                userId: authenticatedUserId!,
                userName: authenticatedUserName!,
              },
            });
          } else {
            // Item deleted since sale: cannot restore. Drop from the map so the
            // audit log and response only report stock actually put back.
            restorations.delete(stockItemId);
            logWarn('Void skipped stock restoration: stock item no longer exists', {
              transactionId: Number(id),
              stockItemId,
              stockItemName: restoration.name,
              quantity: restoration.quantity,
            });
          }
        }

        // 5. Re-read the claimed row (updateMany returns no record).
        const updatedTransaction = await tx.transaction.findUniqueOrThrow({
          where: { id: Number(id) },
        });

        // 5b. Void the linked receipt in the same tx (receipt.transactionId is
        // unique — at most one). Mirrors receiptService.voidReceipt's DB write;
        // already-voided/non-issued receipts are left untouched.
        const issuedReceipt = await tx.receipt.findFirst({
          where: { transactionId: Number(id), status: 'issued' },
        });

        if (issuedReceipt) {
          await tx.receipt.updateMany({
            where: { id: issuedReceipt.id, status: 'issued' },
            data: {
              status: 'voided',
              voidedAt: new Date(),
              voidReason: reason.trim(),
              voidedBy: authenticatedUserId,
              pdfPath: null,
              pdfGeneratedAt: null,
              version: { increment: 1 },
            },
          });
        }

        // 5c. Void the linked invoice in the same tx (invoice.transactionId is
        // unique — at most one). Mirrors invoiceService.voidInvoice's DB write;
        // already-voided/non-issued invoices are left untouched.
        const issuedInvoice = await tx.invoice.findFirst({
          where: { transactionId: Number(id), status: 'issued' },
        });

        if (issuedInvoice) {
          await tx.invoice.updateMany({
            where: { id: issuedInvoice.id, status: 'issued' },
            data: {
              status: 'voided',
              voidedAt: new Date(),
              voidReason: reason.trim(),
              voidedBy: authenticatedUserId,
              pdfPath: null,
              pdfGeneratedAt: null,
              version: { increment: 1 },
            },
          });
        }

        // 5d. Table-check payment: undo the pay route's effect on the open
        // check. The pay route (tableChecks.ts /:id/pay) removes the paid
        // items from check.items, appends a payment row referencing this
        // transaction and flips status to 'paid' on full payment. Voiding
        // that transaction must restore the paid lines, drop the payment row
        // and recompute the status — otherwise the customer's open order
        // permanently loses the item and a fully-voided check stays 'paid'.
        const paidCheckProbe = await tx.tableCheck.findFirst({
          where: {
            payments: { array_contains: { transactionId: Number(id) } },
          },
        });

        if (paidCheckProbe) {
          // Serialize against a concurrent pay (audit 6): hold the check row
          // lock before reading/restoring its items, then re-read so the
          // restore applies to the state the pay committed — a pay landing
          // between the probe and the lock must not be overwritten.
          await tx.$queryRaw`SELECT id FROM table_checks WHERE id = ${paidCheckProbe.id} AND "tenantId" = ${getTenantContext()} FOR UPDATE`;
          const paidCheck = await tx.tableCheck.findUnique({ where: { id: paidCheckProbe.id } });

          if (paidCheck) {
            const priorPayments: TableCheckPayment[] = Array.isArray(paidCheck.payments)
              ? (paidCheck.payments as unknown as TableCheckPayment[])
              : [];
            const remainingPayments = priorPayments.filter(p => p.transactionId !== Number(id));
            const voidedPayment = priorPayments.find(p => p.transactionId === Number(id));
            const currentItems: OrderItem[] = safeJsonParse<OrderItem[]>(paidCheck.items, [], {
              id: paidCheck.id,
              field: 'items',
            });

            // Inverse of the pay route's decrementItems: re-add the paid lines
            // by item id (increment quantity on a surviving partial line, else
            // push the stored item back).
            for (const paidItem of voidedPayment?.items ?? []) {
              const existing = currentItems.find(i => i.id === paidItem.id);
              if (existing) {
                existing.quantity += paidItem.quantity;
              } else {
                currentItems.push({ ...paidItem });
              }
            }

            // Status per the pay route's semantics: 'paid' only when nothing is
            // left to pay (live payments remain and no open items); all other
            // combinations reopen the check.
            const status =
              remainingPayments.length === 0 || currentItems.length > 0
                ? CHECK_STATUS.OPEN
                : CHECK_STATUS.PAID;

            await tx.tableCheck.update({
              where: { id: paidCheck.id },
              data: {
                items: currentItems as unknown as Prisma.InputJsonValue,
                payments: remainingPayments as unknown as Prisma.InputJsonValue,
                status,
                version: { increment: 1 },
              },
            });

            await recomputeTableStatus(tx, paidCheck.tableId);
          }
        }

        // 6. Create audit log for transaction void
        await tx.transactionAuditLog.create({
          data: {
            tenantId: getTenantContext(),
            transactionId: Number(id),
            action: 'void',
            oldValues: {
              status: transaction.status,
              totalCost: decimalToNumber(transaction.totalCost),
              grossMargin: transaction.grossMargin ? decimalToNumber(transaction.grossMargin) : null,
            },
            newValues: {
              status: 'voided',
              voidReason: reason.trim(),
              totalCost: 0,
              restoredItems: Array.from(restorations.entries()).map(([sid, d]) => ({
                stockItemId: sid,
                quantity: d.quantity,
              })),
            },
            userId: authenticatedUserId!,
            userName: authenticatedUserName!,
            ipAddress: req.ip || null,
            userAgent: req.headers['user-agent'] || null,
          },
        });

        return {
          transaction: updatedTransaction,
          voidedReceiptPdfPath: issuedReceipt?.pdfPath ?? null,
          voidedReceiptNumber: issuedReceipt?.receiptNumber ?? null,
          voidedInvoicePdfPath: issuedInvoice?.pdfPath ?? null,
          voidedInvoiceNumber: issuedInvoice?.invoiceNumber ?? null,
          restoredItems: Array.from(restorations.entries()).map(
            ([stockItemId, data]) => ({
              stockItemId,
              ...data,
            })
          ),
        };
      });

      // 7. Post-commit: delete the voided receipt's PDF (best-effort — storage
      // delete cannot join the DB transaction; same as receiptService.voidReceipt)
      if (result.voidedReceiptPdfPath) {
        try {
          await deletePDFFromStorage(result.voidedReceiptPdfPath);
          logInfo('PDF deleted for receipt voided via transaction void', {
            transactionId: Number(id),
            receiptNumber: result.voidedReceiptNumber,
            pdfPath: result.voidedReceiptPdfPath,
          });
        } catch (pdfError) {
          logError('Failed to delete PDF on transaction void', {
            transactionId: Number(id),
            receiptNumber: result.voidedReceiptNumber,
            pdfPath: result.voidedReceiptPdfPath,
            error: pdfError instanceof Error ? pdfError.message : String(pdfError),
          });
        }
      }

      // Post-commit: delete the voided invoice's PDF (best-effort; same as
      // invoiceService.voidInvoice — note the 'invoice' storage kind)
      if (result.voidedInvoicePdfPath) {
        try {
          await deletePDFFromStorage(result.voidedInvoicePdfPath, 'invoice');
          logInfo('PDF deleted for invoice voided via transaction void', {
            transactionId: Number(id),
            invoiceNumber: result.voidedInvoiceNumber,
            pdfPath: result.voidedInvoicePdfPath,
          });
        } catch (pdfError) {
          logError('Failed to delete invoice PDF on transaction void', {
            transactionId: Number(id),
            invoiceNumber: result.voidedInvoiceNumber,
            pdfPath: result.voidedInvoicePdfPath,
            error: pdfError instanceof Error ? pdfError.message : String(pdfError),
          });
        }
      }

      logInfo('Transaction voided', {
        transactionId: Number(id),
        reason,
        restoredItems: result.restoredItems.length,
        userId: authenticatedUserId,
      });

      res.json({
        message: t('errors:transactions.voidSuccess'),
        transaction: {
          ...result.transaction,
          subtotal: decimalToNumber(result.transaction.subtotal),
          tax: decimalToNumber(result.transaction.tax),
          tip: decimalToNumber(result.transaction.tip),
          total: decimalToNumber(result.transaction.total),
          discount: decimalToNumber(result.transaction.discount),
        },
        restoredItems: result.restoredItems,
      });
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === t('errors:transactions.notFoundCode')) {
          return res.status(404).json({ error: t('errors:transactions.notFound') });
        }
        if (error.message === t('errors:transactions.alreadyVoidedCode')) {
          return res.status(409).json({ error: t('errors:transactions.alreadyVoided') });
        }
        if (error.message === t('errors:transactions.invalidStatusCode')) {
          return res.status(400).json({ error: t('errors:transactions.invalidVoidStatus') });
        }
        if (error.message === 'VOID_REQUIRES_LEDGER_SNAPSHOT') {
          // Pre-ledger transaction with consumed stock: restoring from the
          // current recipe could put back wrong quantities. Refuse instead.
          return res.status(409).json({
            error: 'Transaction predates consumption-ledger snapshots; stock cannot be restored safely. Record a manual stock adjustment instead.',
          });
        }
      }
      logError('Error voiding transaction', { error, transactionId: id });
      res.status(500).json({ error: t('errors:transactions.voidFailed') });
    }
  }
);


export default transactionsRouter;
