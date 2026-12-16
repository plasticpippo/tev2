export const CONSUMED_TRANSACTION_STATUSES: readonly ['completed', 'complimentary'] = ['completed', 'complimentary'];
export const CONSUMED_TRANSACTION_STATUSES_MUTABLE: string[] = ['completed', 'complimentary'];
export type ConsumedTransactionStatus = typeof CONSUMED_TRANSACTION_STATUSES[number];

export function isConsumedTransactionStatus(status: string): status is ConsumedTransactionStatus {
  return CONSUMED_TRANSACTION_STATUSES.includes(status as ConsumedTransactionStatus);
}

// paymentMethod is a free string at the API boundary and rows were written with
// mixed casings ('Cash', 'CASH', 'cash', 'card'); dashboards compared with ===
// and silently dropped the other spellings. One stored spelling fixes that at
// the root; unknown methods are kept verbatim.
export function canonicalPaymentMethod(method: unknown): string {
  const raw = typeof method === 'string' ? method.trim() : '';
  switch (raw.toLowerCase()) {
    case 'cash': return 'Cash';
    case 'card': return 'Card';
    default: return raw || 'Other';
  }
}