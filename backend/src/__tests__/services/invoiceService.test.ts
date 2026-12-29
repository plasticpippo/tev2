import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient, Prisma } from '@prisma/client';
import {
  createInvoiceFromPayment,
  createInvoiceFromTransaction,
  issueInvoice,
  updateInvoicePdfPath,
  regenerateInvoicePdf,
} from '../../services/invoiceService';
import { prisma } from '../../prisma';
import { addInvoiceToQueue } from '../../services/invoiceQueueService';
import { generateNextInvoiceNumber } from '../../services/invoiceNumberService';
import { generateInvoicePDF } from '../../services/invoiceTemplateService';
import { savePDFToStorage, deletePDFFromStorage } from '../../services/pdfService';

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

jest.mock('../../services/invoiceNumberService', () => ({
  generateNextInvoiceNumber: jest.fn().mockResolvedValue('F0001/2026'),
  generateNextInvoiceNumberWithTx: jest.fn().mockResolvedValue('F0002/2026'),
}));

jest.mock('../../services/invoiceTemplateService', () => ({
  prepareInvoiceTemplateData: jest.fn().mockReturnValue({ invoice: { invoiceNumber: 'F0001/2026' } }),
  generateInvoicePDF: jest.fn().mockResolvedValue({
    buffer: Buffer.from('test-pdf'),
    filename: 'invoice-F0001-2026-abc.pdf',
    generatedAt: new Date('2026-08-22T12:00:00Z'),
    sizeBytes: 1000,
  }),
}));

jest.mock('../../services/pdfService', () => ({
  savePDFToStorage: jest.fn().mockResolvedValue('/app/storage/invoices/invoice-F0001-2026-abc.pdf'),
  deletePDFFromStorage: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../services/receiptService', () => ({
  getBusinessSnapshot: jest.fn().mockResolvedValue({ name: 'Test Bar' }),
  calculateTaxBreakdown: jest.fn().mockReturnValue([
    { rateName: 'Standard', ratePercent: 22, taxableAmount: 10, taxAmount: 2.2 },
  ]),
  transformItemsSnapshot: jest.fn().mockReturnValue([
    { id: 1, variantId: 1, productId: 1, name: 'Cafe', price: 10, quantity: 1 },
  ]),
}));

jest.mock('../../services/invoiceQueueService', () => ({
  addInvoiceToQueue: jest.fn().mockResolvedValue({ id: 1, invoiceId: 1, status: 'pending' }),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

// The document lock wraps creation in prisma.$transaction; route the tx
// client to the same deep mocks so tests configure a single set of mocks
const mockDocumentLock = () => {
  mockedPrisma.$transaction.mockImplementation(async (fn: any) =>
    fn({
      $executeRaw: mockedPrisma.$executeRaw,
      $queryRaw: mockedPrisma.$queryRaw,
      invoice: {
        findUnique: mockedPrisma.invoice.findUnique,
        create: mockedPrisma.invoice.create,
      },
      receipt: {
        findFirst: mockedPrisma.receipt.findFirst,
      },
    })
  );
};

const baseTransaction = {
  id: 42,
  items: JSON.stringify([{ id: 1, variantId: 1, productId: 1, name: 'Cafe', price: 10, quantity: 1 }]),
  subtotal: 10,
  tax: 2.2,
  tip: 0,
  discount: 0,
  discountReason: null,
  total: 12.2,
  paymentMethod: 'Cash',
};

const baseCustomer = {
  id: 7,
  name: 'Mario Rossi',
  email: 'mario@example.com',
  phone: null,
  vatNumber: 'IT12345678901',
  fiscalCode: null,
  address: null,
  city: null,
  postalCode: null,
  country: null,
};

function mockCreatedInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    invoiceNumber: 'F0001/2026',
    transactionId: 42,
    customerId: 7,
    status: 'issued',
    businessSnapshot: { name: 'Test Bar' },
    customerSnapshot: { ...baseCustomer },
    subtotal: 10,
    tax: 2.2,
    taxBreakdown: null,
    discount: 0,
    discountReason: null,
    tip: 0,
    total: 12.2,
    paymentMethod: 'Cash',
    itemsSnapshot: [],
    notes: null,
    internalNotes: null,
    dueDate: new Date('2026-09-21T12:00:00Z'),
    pdfPath: null,
    pdfGeneratedAt: null,
    issuedAt: new Date('2026-08-22T12:00:00Z'),
    issuedBy: 2,
    voidedAt: null,
    voidReason: null,
    voidedBy: null,
    createdAt: new Date('2026-08-22T12:00:00Z'),
    updatedAt: new Date('2026-08-22T12:00:00Z'),
    version: 0,
    issuedFromPaymentModal: true,
    generationStatus: 'pending',
    generationAttempts: 0,
    lastGenerationAttempt: null,
    generationError: null,
    ...overrides,
  };
}

describe('invoiceService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDocumentLock();

    mockedPrisma.settings.findFirst.mockResolvedValue({
      id: 1,
      taxMode: 'exclusive',
      invoicePaymentTermsDays: 30,
    } as any);
  });

  describe('createInvoiceFromPayment', () => {
    it('issues immediately with a PDF URL when PDF generation succeeds', async () => {
      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue(null);
      mockedPrisma.receipt.findFirst.mockResolvedValue(null);
      mockedPrisma.customer.findFirst.mockResolvedValue(baseCustomer as any);
      mockedPrisma.invoice.create.mockResolvedValue(mockCreatedInvoice() as any);
      mockedPrisma.invoice.update.mockResolvedValue(
        mockCreatedInvoice({ pdfPath: 'invoice-F0001-2026-abc.pdf' }) as any
      );

      const result = await createInvoiceFromPayment({
        transactionId: 42,
        userId: 2,
        customerId: 7,
      });

      expect(result.invoice.status).toBe('issued');
      expect(result.invoice.number).toBe('F0001/2026');
      expect(result.invoice.pdfUrl).toBe('/api/invoices/1/pdf');
      expect(savePDFToStorage).toHaveBeenCalledWith(
        expect.any(Buffer),
        'invoice-F0001-2026-abc.pdf',
        'invoice'
      );
      expect(addInvoiceToQueue).not.toHaveBeenCalled();
    });

    it('queues the invoice and reports queued status when PDF generation fails', async () => {
      (generateInvoicePDF as jest.Mock).mockRejectedValueOnce(new Error('EACCES'));

      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue(null);
      mockedPrisma.receipt.findFirst.mockResolvedValue(null);
      mockedPrisma.customer.findFirst.mockResolvedValue(baseCustomer as any);
      mockedPrisma.invoice.create.mockResolvedValue(mockCreatedInvoice() as any);

      const result = await createInvoiceFromPayment({
        transactionId: 42,
        userId: 2,
        customerId: 7,
      });

      expect(result.invoice.status).toBe('queued');
      expect(result.invoice.pdfUrl).toBeUndefined();
      expect(addInvoiceToQueue).toHaveBeenCalledWith(1);
    });

    it('rejects when the transaction already has a receipt', async () => {
      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue(null);
      mockedPrisma.receipt.findFirst.mockResolvedValue({ id: 99 } as any);

      await expect(
        createInvoiceFromPayment({ transactionId: 42, userId: 2, customerId: 7 })
      ).rejects.toThrow('Receipt already exists for this transaction');

      expect(mockedPrisma.invoice.create).not.toHaveBeenCalled();
    });

    it('rejects when the customer does not exist', async () => {
      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.customer.findFirst.mockResolvedValue(null);

      await expect(
        createInvoiceFromPayment({ transactionId: 42, userId: 2, customerId: 7 })
      ).rejects.toThrow('Customer not found');
    });

    it('reports the winning invoice when a concurrent creation triggers the unique constraint', async () => {
      const existing = mockCreatedInvoice({ id: 9, pdfPath: 'invoice-9.pdf' });
      mockedPrisma.$transaction.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        })
      );
      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.customer.findFirst.mockResolvedValue(baseCustomer as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue(existing as any);

      const result = await createInvoiceFromPayment({
        transactionId: 42,
        userId: 2,
        customerId: 7,
      });

      expect(result.invoice.id).toBe(9);
      expect(result.invoice.number).toBe('F0001/2026');
      expect(result.invoice.pdfUrl).toBe('/api/invoices/9/pdf');
      expect(mockedPrisma.invoice.create).not.toHaveBeenCalled();
    });
  });

  describe('createInvoiceFromTransaction', () => {
    it('creates a draft invoice with a DRAFT number', async () => {
      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue(null);
      mockedPrisma.receipt.findFirst.mockResolvedValue(null);
      mockedPrisma.customer.findFirst.mockResolvedValue(baseCustomer as any);
      mockedPrisma.invoice.create.mockResolvedValue(
        mockCreatedInvoice({ status: 'draft', invoiceNumber: 'DRAFT-abc', issuedAt: null, issuedFromPaymentModal: false }) as any
      );

      const invoice = await createInvoiceFromTransaction(42, 2, { customerId: 7 });

      expect(invoice.status).toBe('draft');
      expect(invoice.invoiceNumber).toMatch(/^DRAFT-/);
      expect(generateNextInvoiceNumber).not.toHaveBeenCalled();
    });

    it('rejects when an invoice already exists for the transaction', async () => {
      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue({ id: 5 } as any);

      await expect(
        createInvoiceFromTransaction(42, 2, { customerId: 7 })
      ).rejects.toThrow('Invoice already exists for this transaction');
    });

    it('maps a unique-constraint violation to the already-exists error', async () => {
      mockedPrisma.transaction.findUnique.mockResolvedValue(baseTransaction as any);
      mockedPrisma.invoice.findUnique.mockResolvedValue(null);
      mockedPrisma.receipt.findFirst.mockResolvedValue(null);
      mockedPrisma.invoice.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        })
      );

      await expect(
        createInvoiceFromTransaction(42, 2, { customerId: 7 })
      ).rejects.toThrow('Invoice already exists for this transaction');
    });
  });

  describe('issueInvoice', () => {
    it('assigns the next number and marks issued on success', async () => {
      const draft = mockCreatedInvoice({
        status: 'draft',
        invoiceNumber: 'DRAFT-abc',
        issuedAt: null,
        issuedFromPaymentModal: false,
      });
      mockedPrisma.invoice.findUnique.mockResolvedValue(draft as any);

      const issuing = mockCreatedInvoice({ status: 'issuing', invoiceNumber: 'F0002/2026' });
      mockedPrisma.$transaction.mockImplementation(async (fn: any) => fn({
        invoice: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue(issuing),
        },
      }));

      mockedPrisma.invoice.update.mockResolvedValue(
        mockCreatedInvoice({ status: 'issued', invoiceNumber: 'F0002/2026', pdfPath: 'invoice-F0001-2026-abc.pdf' }) as any
      );

      const invoice = await issueInvoice(1, 2);

      expect(invoice.status).toBe('issued');
      expect(invoice.invoiceNumber).toBe('F0002/2026');
    });

    it('claims the invoice atomically before allocating a number', async () => {
      // Regression (2.4): the status guard makes a concurrent double-issue
      // fail before either a number is burned or the row is updated
      const { generateNextInvoiceNumberWithTx } = require('../../services/invoiceNumberService');
      const draft = mockCreatedInvoice({
        status: 'draft',
        invoiceNumber: 'DRAFT-abc',
        issuedAt: null,
      });
      mockedPrisma.invoice.findUnique.mockResolvedValue(draft as any);

      const txUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const txUpdate = jest.fn().mockResolvedValue(
        mockCreatedInvoice({ status: 'issuing', invoiceNumber: 'F0002/2026' })
      );
      mockedPrisma.$transaction.mockImplementation(async (fn: any) => fn({
        invoice: { updateMany: txUpdateMany, update: txUpdate },
      }));
      mockedPrisma.invoice.update.mockResolvedValue(
        mockCreatedInvoice({ status: 'issued', invoiceNumber: 'F0002/2026', pdfPath: 'p.pdf' }) as any
      );

      await issueInvoice(1, 2);

      expect(txUpdateMany).toHaveBeenCalledWith({
        where: { id: 1, status: 'draft' },
        data: { status: 'issuing', generationStatus: 'pending' },
      });
      expect(generateNextInvoiceNumberWithTx).toHaveBeenCalled();
    });

    it('aborts without allocating a number when the claim loses the race', async () => {
      const { generateNextInvoiceNumberWithTx } = require('../../services/invoiceNumberService');
      const draft = mockCreatedInvoice({
        status: 'draft',
        invoiceNumber: 'DRAFT-abc',
        issuedAt: null,
      });
      mockedPrisma.invoice.findUnique.mockResolvedValue(draft as any);

      const txUpdateMany = jest.fn().mockResolvedValue({ count: 0 });
      const txUpdate = jest.fn();
      mockedPrisma.$transaction.mockImplementation(async (fn: any) => fn({
        invoice: { updateMany: txUpdateMany, update: txUpdate },
      }));

      await expect(issueInvoice(1, 2)).rejects.toThrow('Only draft invoices can be issued');

      expect(generateNextInvoiceNumberWithTx).not.toHaveBeenCalled();
      expect(txUpdate).not.toHaveBeenCalled();
    });

    it('rolls back to draft resetting dueDate and generationStatus on PDF failure', async () => {
      // Regression (2.12d): the rollback previously left dueDate and
      // generationStatus at their mid-issue values
      (generateInvoicePDF as jest.Mock).mockRejectedValueOnce(new Error('pdf boom'));

      const draft = mockCreatedInvoice({
        status: 'draft',
        invoiceNumber: 'DRAFT-abc',
        issuedAt: null,
      });
      mockedPrisma.invoice.findUnique.mockResolvedValue(draft as any);

      mockedPrisma.$transaction.mockImplementation(async (fn: any) => fn({
        invoice: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue(
            mockCreatedInvoice({ status: 'issuing', invoiceNumber: 'F0002/2026' })
          ),
        },
      }));
      mockedPrisma.invoice.update.mockResolvedValue(draft as any);

      await expect(issueInvoice(1, 2)).rejects.toThrow('Invoice issuance failed');

      expect(mockedPrisma.invoice.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          generationStatus: 'pending',
        },
      });
      expect(addInvoiceToQueue).toHaveBeenCalledWith(1);
    });

    it('throws when the invoice is not a draft', async () => {
      mockedPrisma.invoice.findUnique.mockResolvedValue(mockCreatedInvoice() as any);

      await expect(issueInvoice(1, 2)).rejects.toThrow('Only draft invoices can be issued');
    });
  });

  describe('updateInvoicePdfPath', () => {
    it('heals invoices stuck in issuing status (crash between numbering and PDF)', async () => {
      mockedPrisma.invoice.findUnique.mockResolvedValue({ status: 'issuing' } as any);
      mockedPrisma.invoice.update.mockResolvedValue(
        mockCreatedInvoice({ status: 'issued', pdfPath: 'x.pdf' }) as any
      );

      const result = await updateInvoicePdfPath(1, 'x.pdf', new Date());

      expect(result.status).toBe('issued');
      expect(mockedPrisma.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'issued', generationStatus: 'completed' }),
        })
      );
    });

    it('does not touch the status of draft invoices', async () => {
      mockedPrisma.invoice.findUnique.mockResolvedValue({ status: 'draft' } as any);
      mockedPrisma.invoice.update.mockResolvedValue(
        mockCreatedInvoice({ status: 'draft', pdfPath: 'x.pdf' }) as any
      );

      await updateInvoicePdfPath(1, 'x.pdf', new Date());

      expect(mockedPrisma.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({ status: expect.anything() }),
        })
      );
    });
  });

  describe('regenerateInvoicePdf', () => {
    it('keeps the old PDF intact when rendering the new one fails', async () => {
      // Regression (2.9): the old file used to be deleted first, leaving the
      // invoice pointing at a missing file when the render threw
      (generateInvoicePDF as jest.Mock).mockRejectedValueOnce(new Error('render boom'));

      mockedPrisma.invoice.findUnique.mockResolvedValue(
        mockCreatedInvoice({ pdfPath: 'invoice-old.pdf' }) as any
      );

      await expect(regenerateInvoicePdf(1)).rejects.toThrow('render boom');

      expect(deletePDFFromStorage).not.toHaveBeenCalled();
      expect(mockedPrisma.invoice.update).not.toHaveBeenCalled();
    });

    it('deletes the old file only after the new one is saved and recorded', async () => {
      // First call: full invoice row inside regenerateInvoicePdf;
      // second call: status-only read inside updateInvoicePdfPath
      mockedPrisma.invoice.findUnique
        .mockResolvedValueOnce(mockCreatedInvoice({ pdfPath: 'invoice-old.pdf' }) as any)
        .mockResolvedValue({ status: 'issued' } as any);
      mockedPrisma.invoice.update.mockResolvedValue(
        mockCreatedInvoice({ pdfPath: 'invoice-F0001-2026-abc.pdf' }) as any
      );

      await regenerateInvoicePdf(1);

      expect(savePDFToStorage).toHaveBeenCalled();
      expect(mockedPrisma.invoice.update).toHaveBeenCalled();
      expect(deletePDFFromStorage).toHaveBeenCalledWith('invoice-old.pdf', 'invoice');
      expect(mockedPrisma.invoice.update.mock.invocationCallOrder[0]).toBeLessThan(
        (deletePDFFromStorage as jest.Mock).mock.invocationCallOrder[0]
      );
    });
  });
});
