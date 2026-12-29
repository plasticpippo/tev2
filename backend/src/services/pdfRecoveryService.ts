import { db } from '../db';
import fs from 'fs/promises';
import { logInfo, logError } from '../utils/logger';
import { getPDFPath } from './pdfService';
// TENANT-MERGE: these queries run in request context — once db.ts becomes the
// tenant-scoped client and this import switches to it, they are auto-scoped
// to the caller's tenant via ALS (until then they see all rows).
// import { db as prisma } from '../db';


/**
 * Recovers missing PDF files for issued receipts.
 *
 * Iterates through issued receipts whose PDF file is missing on disk (or whose
 * pdfPath was never recorded), regenerates the PDF, and updates the database
 * with the NEW filename.
 *
 * @param limit - Maximum number of receipts to process (default: 50)
 * @returns Summary of recovery results with counts of recovered, failed, and skipped receipts
 */

export async function recoverMissingPDFs(limit: number = 50): Promise<{
  recovered: number;
  failed: number;
  skipped: number;
}> {
  logInfo('Starting PDF recovery process');

  const receiptsWithPDF = await db.receipt.findMany({
    where: {
      status: 'issued',
      pdfGeneratedAt: { not: null },
    },
    select: {
      id: true,
      receiptNumber: true,
      pdfPath: true,
      issuedAt: true,
    },
    orderBy: { issuedAt: 'desc' },
    take: limit,
  });

  let recovered = 0;
  let failed = 0;
  let skipped = 0;

  for (const receipt of receiptsWithPDF) {
    // Resolve per tenant via the pdfService storage helper — the legacy
    // STORAGE_PATH join missed per-tenant directories. A null pdfPath counts
    // as missing (best-effort: the regenerated file gets recorded below).
    const fullPath = receipt.pdfPath ? await getPDFPath(receipt.pdfPath, 'receipt') : null;
    let exists = false;
    if (fullPath) {
      try {
        await fs.access(fullPath, fs.constants.R_OK);
        exists = true;
      } catch {
        // missing → regenerate below
      }
    }

    if (exists) {
      skipped++;
      continue;
    }

    logInfo(`PDF file missing for receipt ${receipt.receiptNumber}, regenerating...`, {
      receiptId: receipt.id,
      receiptNumber: receipt.receiptNumber,
      missingPath: fullPath ?? '(no pdfPath recorded)',
    });

    try {
        const fullReceipt = await db.receipt.findUnique({
          where: { id: receipt.id },
          select: {
            id: true,
            receiptNumber: true,
            transactionId: true,
            customerId: true,
            status: true,
            subtotal: true,
            tax: true,
            tip: true,
            total: true,
            discount: true,
            discountReason: true,
            paymentMethod: true,
            itemsSnapshot: true,
            taxBreakdown: true,
            notes: true,
            internalNotes: true,
            pdfPath: true,
            pdfGeneratedAt: true,
            issuedAt: true,
            issuedBy: true,
            businessSnapshot: true,
            customerSnapshot: true,
          },
        });

        if (!fullReceipt) {
          logError(`Receipt not found during recovery: ${receipt.id}`);
          failed++;
          continue;
        }

        const { renderReceiptPDF } = await import('./receiptTemplateService');
        const { savePDFToStorage } = await import('./pdfService');
        const { prepareReceiptTemplateData } = await import('../types/receipt-template');
        const { toReceiptDTO } = await import('../types/receipt');

        const receiptDTO = toReceiptDTO(fullReceipt);
        const templateData = prepareReceiptTemplateData(receiptDTO);

        const pdfResult = await renderReceiptPDF(templateData);

        await savePDFToStorage(pdfResult.buffer, pdfResult.filename);

        await db.receipt.update({
          where: { id: receipt.id },
          data: {
            // Point the row at the NEW file — the old path is stale/missing
            pdfPath: pdfResult.filename,
            pdfGeneratedAt: pdfResult.generatedAt,
            version: { increment: 1 },
          },
        });

        recovered++;
        logInfo(`Successfully recovered PDF for receipt ${receipt.receiptNumber}`, {
          receiptId: receipt.id,
          receiptNumber: receipt.receiptNumber,
        });
      } catch (recoveryError) {
        logError(`Failed to recover PDF for receipt ${receipt.receiptNumber}`, {
          receiptId: receipt.id,
          receiptNumber: receipt.receiptNumber,
          error: recoveryError instanceof Error ? recoveryError.message : 'Unknown error',
        });
        failed++;
      }
  }

  const summary = { recovered, failed, skipped };
  logInfo('PDF recovery completed', summary);

  return summary;
}
