import { unwrapJsonColumn } from '../utils/jsonParser';
import { toReceiptDTO } from '../types/receipt';
import { toInvoiceDTO } from '../types/invoice';

// Legacy rows stored some jsonb columns double-encoded (a JSON string inside the
// column): the receipt list showed an empty customer cell for R-000001.
describe('unwrapJsonColumn', () => {
  it('parses (double-)encoded strings and passes objects, null and plain text through', () => {
    const snap = { name: 'Acme Events Srl', email: 'billing@acme-events.it' };
    expect(unwrapJsonColumn(JSON.stringify(snap))).toEqual(snap);
    expect(unwrapJsonColumn(JSON.stringify(JSON.stringify(snap)))).toEqual(snap);
    expect(unwrapJsonColumn(snap)).toEqual(snap);
    expect(unwrapJsonColumn(null)).toBeNull();
    expect(unwrapJsonColumn(undefined)).toBeUndefined();
    expect(unwrapJsonColumn('not json')).toBe('not json');
  });

  it('toReceiptDTO / toInvoiceDTO answer parsed snapshots for legacy rows', () => {
    const base = {
      id: 1,
      transactionId: 2,
      customerId: 3,
      status: 'issued',
      businessSnapshot: JSON.stringify({ name: 'The Velvet Lounge' }),
      customerSnapshot: JSON.stringify(JSON.stringify({ id: 3, name: 'Acme Events Srl' })),
      subtotal: '10',
      tax: '2',
      taxBreakdown: JSON.stringify([{ rateName: 'Standard', ratePercent: 22, taxableAmount: 10, taxAmount: 2 }]),
      discount: 0,
      discountReason: null,
      tip: 0,
      total: '12',
      paymentMethod: 'Cash',
      itemsSnapshot: JSON.stringify([]),
      notes: null,
      internalNotes: null,
      pdfPath: null,
      invoiceNumber: 'F0001/2026',
      dueDate: null,
    };
    const receipt: any = toReceiptDTO(base);
    expect(receipt.businessSnapshot).toEqual({ name: 'The Velvet Lounge' });
    expect(receipt.customerSnapshot).toEqual({ id: 3, name: 'Acme Events Srl' });
    expect(receipt.taxBreakdown[0].taxAmount).toBe(2);
    expect(receipt.itemsSnapshot).toEqual([]);

    const invoice: any = toInvoiceDTO(base as any);
    expect(invoice.customerSnapshot).toEqual({ id: 3, name: 'Acme Events Srl' });
    expect(invoice.itemsSnapshot).toEqual([]);
  });
});
