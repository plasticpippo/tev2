import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import {
  calculateTaxBreakdown,
  issueDraftReceipt,
  updateReceiptPdfPath,
} from '../../services/receiptService';
import { prisma } from '../../prisma';
import { addToQueue } from '../../services/receiptQueueService';

// Mock dependencies
jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

jest.mock('../../services/receiptNumberService', () => ({
  generateNextReceiptNumber: jest.fn().mockResolvedValue('R000001'),
  generateNextReceiptNumberWithTx: jest.fn().mockResolvedValue('R000001'),
}));

jest.mock('../../services/receiptTemplateService', () => ({
  prepareReceiptTemplateData: jest.fn().mockReturnValue({
    receipt: { receiptNumber: 'R000001' },
    locale: 'en',
    currency: 'EUR',
  }),
  renderReceiptPDF: jest.fn().mockResolvedValue({
    buffer: Buffer.from('test-pdf'),
    filename: 'receipt-R000001-test.pdf',
    generatedAt: new Date(),
    sizeBytes: 1000,
  }),
}));

jest.mock('../../services/pdfService', () => ({
  savePDFToStorage: jest.fn().mockResolvedValue(undefined),
  deletePDFFromStorage: jest.fn().mockResolvedValue(undefined),
  getPDFPath: jest.fn(),
}));

jest.mock('../../services/receiptQueueService', () => ({
  addToQueue: jest.fn().mockResolvedValue({ id: 1, receiptId: 1, status: 'pending' }),
}));

jest.mock('../../services/emailTemplateService', () => ({
  renderEmailHtml: jest.fn().mockResolvedValue('<html></html>'),
  renderEmailText: jest.fn().mockResolvedValue('text'),
}));

jest.mock('../../types/receipt', () => ({
  toReceiptDTO: jest.fn((receipt: any) => ({ ...receipt })),
  toReceiptDTOArray: jest.fn((receipts: any[]) => receipts.map((r) => ({ ...r }))),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

// issueDraftReceipt runs its claim + update inside prisma.$transaction; the
// tx client is routed to explicit jest.fn()s so each test can assert them
const routeIssueTransaction = (claim: { count: number }, updatedReceipt: any) => {
  const txClaim = jest.fn().mockResolvedValue(claim);
  const txUpdate = jest.fn().mockResolvedValue(updatedReceipt);
  mockedPrisma.$transaction.mockImplementation(async (fn: any) =>
    fn({
      receipt: {
        updateMany: txClaim,
        update: txUpdate,
      },
    })
  );
  return { txClaim, txUpdate };
};

describe('receiptService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ============================================================================
  // calculateTaxBreakdown tests
  // ============================================================================
  describe('calculateTaxBreakdown', () => {
    it('should treat an explicit 0% rate as 0, not the 22% default', () => {
      // Regression (2.8): `effectiveTaxRate || 0.22` turned exempt items into
      // 22% in the printed VAT breakdown while the transaction tax was 0
      const breakdown = calculateTaxBreakdown(
        [{ name: 'Water', price: 1, quantity: 2, effectiveTaxRate: 0 }],
        'exclusive'
      );

      expect(breakdown).toEqual([
        expect.objectContaining({ ratePercent: 0, taxableAmount: 2, taxAmount: 0 }),
      ]);
    });

    it('should keep tax rate names containing hyphens intact', () => {
      // Regression (2.7): names like "IVA-10" must survive aggregation
      const breakdown = calculateTaxBreakdown(
        [{ name: 'Panino', price: 10, quantity: 1, taxRateName: 'IVA-10', taxRatePercent: 10 }],
        'exclusive'
      );

      expect(breakdown).toEqual([
        expect.objectContaining({ rateName: 'IVA-10', ratePercent: 10 }),
      ]);
    });

    it('should default to 22% only when the rate is missing entirely', () => {
      const breakdown = calculateTaxBreakdown(
        [{ name: 'Espresso', price: 1, quantity: 1 }],
        'exclusive'
      );

      expect(breakdown).toEqual([
        expect.objectContaining({ ratePercent: 22, taxAmount: 0.22 }),
      ]);
    });

    it('should reconcile per-line rounding to the stored subtotal and tax (largest line takes the remainder)', () => {
      // Issue 12: 3×€10.00 at 22% VAT-inclusive with a €1.00 total discount
      // (factor 29/30). Naive per-line rounding prints 9.67×3 = 29.01 and
      // VAT 5.22 while the stored transaction is 29.00 / 5.23 — the largest
      // line must absorb the residual so the printed breakdown matches.
      const items = [
        { name: 'A', price: 10, quantity: 1, discountFactor: 29 / 30 },
        { name: 'B', price: 10, quantity: 1, discountFactor: 29 / 30 },
        { name: 'C', price: 10, quantity: 1, discountFactor: 29 / 30 },
      ];
      const breakdown = calculateTaxBreakdown(items, 'inclusive', 29, 5.23);

      expect(breakdown).toHaveLength(1);
      expect(breakdown![0].taxAmount).toBe(5.23); // not 5.22
      // taxable + tax must equal the stored 29.00 (not 29.01)
      expect(breakdown![0].taxableAmount + breakdown![0].taxAmount).toBe(29);
    });
  });

  // ============================================================================
  // issueDraftReceipt tests
  // ============================================================================
  describe('issueDraftReceipt', () => {
    const draftReceipt = {
      id: 1,
      receiptNumber: 'DRAFT-uuid',
      status: 'draft',
      customerId: null,
      customerSnapshot: null,
      notes: null,
    };

    it('should claim the receipt atomically before allocating a number', async () => {
      const updatedReceipt = { ...draftReceipt, status: 'issuing', receiptNumber: 'R000001' };
      const { txClaim } = routeIssueTransaction({ count: 1 }, updatedReceipt);

      mockedPrisma.receipt.findUnique.mockResolvedValue(draftReceipt as any);
      mockedPrisma.receipt.update.mockResolvedValue({
        ...updatedReceipt,
        status: 'issued',
        pdfPath: 'receipt-R000001-test.pdf',
        generationStatus: 'completed',
      } as any);

      await issueDraftReceipt(1, 1);

      expect(txClaim).toHaveBeenCalledWith({
        where: { id: 1, status: 'draft' },
        data: { status: 'issuing' },
      });
    });

    it('should mark generation as completed on successful issue', async () => {
      // Regression (2.1): the final update never set generationStatus, so
      // manual receipts polluted the pending list forever
      const updatedReceipt = { ...draftReceipt, status: 'issuing', receiptNumber: 'R000001' };
      routeIssueTransaction({ count: 1 }, updatedReceipt);

      mockedPrisma.receipt.findUnique.mockResolvedValue(draftReceipt as any);
      mockedPrisma.receipt.update.mockResolvedValue({
        ...updatedReceipt,
        status: 'issued',
        pdfPath: 'receipt-R000001-test.pdf',
        generationStatus: 'completed',
      } as any);

      await issueDraftReceipt(1, 1);

      expect(mockedPrisma.receipt.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: expect.objectContaining({
          status: 'issued',
          generationStatus: 'completed',
        }),
      });
    });

    it('should abort without allocating a number when the claim loses the race', async () => {
      // Regression (2.4): two concurrent issues both allocated a fiscal
      // number; the loser must now fail before touching the sequence
      const { generateNextReceiptNumberWithTx } = require('../../services/receiptNumberService');
      const { txClaim, txUpdate } = routeIssueTransaction({ count: 0 }, null);

      mockedPrisma.receipt.findUnique.mockResolvedValue(draftReceipt as any);

      await expect(issueDraftReceipt(1, 1)).rejects.toThrow('Only draft receipts can be issued');

      expect(txClaim).toHaveBeenCalled();
      expect(generateNextReceiptNumberWithTx).not.toHaveBeenCalled();
      expect(txUpdate).not.toHaveBeenCalled();
    });

    it('keeps the allocated number and parks the receipt in the generation queue on PDF failure', async () => {
      // Regression (2.12d / item 6): the old rollback rewrote status to draft
      // — burning the allocated fiscal number. The number stays consumed;
      // the receipt keeps status issuing and is queued for PDF retry.
      const { renderReceiptPDF } = require('../../services/receiptTemplateService');
      renderReceiptPDF.mockRejectedValueOnce(new Error('pdf boom'));

      const updatedReceipt = { ...draftReceipt, status: 'issuing', receiptNumber: 'R000001' };
      routeIssueTransaction({ count: 1 }, updatedReceipt);

      mockedPrisma.receipt.findUnique.mockResolvedValue(draftReceipt as any);
      mockedPrisma.receipt.update.mockResolvedValue(draftReceipt as any);

      await expect(issueDraftReceipt(1, 1)).rejects.toThrow('Receipt issuance failed');

      expect(mockedPrisma.receipt.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          generationStatus: 'pending',
        },
      });
      expect(addToQueue).toHaveBeenCalledWith(1);
    });
  });

  // ============================================================================
  // updateReceiptPdfPath tests
  // ============================================================================
  describe('updateReceiptPdfPath', () => {
    it('should mark generation as completed', async () => {
      // Regression (2.1): PDFs healed on the fly stayed generationStatus
      // 'pending' and were regenerated again by the queue worker
      mockedPrisma.receipt.findUnique.mockResolvedValue({ status: 'issued' } as any);
      mockedPrisma.receipt.update.mockResolvedValue({ id: 1, status: 'issued' } as any);

      await updateReceiptPdfPath(1, 'receipt-new.pdf', new Date());

      expect(mockedPrisma.receipt.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: expect.objectContaining({
          pdfPath: 'receipt-new.pdf',
          generationStatus: 'completed',
        }),
      });
      const data = mockedPrisma.receipt.update.mock.calls[0][0].data;
      expect(data.status).toBeUndefined();
    });

    it('should heal receipts stuck in issuing status', async () => {
      // Regression (2.2): a crash between number allocation and PDF
      // completion left receipts in 'issuing' forever with no recovery
      mockedPrisma.receipt.findUnique.mockResolvedValue({ status: 'issuing' } as any);
      mockedPrisma.receipt.update.mockResolvedValue({ id: 1, status: 'issued' } as any);

      await updateReceiptPdfPath(1, 'receipt-new.pdf', new Date());

      expect(mockedPrisma.receipt.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: expect.objectContaining({
          status: 'issued',
          generationStatus: 'completed',
        }),
      });
    });
  });
});
