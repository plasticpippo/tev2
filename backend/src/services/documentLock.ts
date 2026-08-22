import { prisma } from '../prisma';

export type TransactionClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// Distinct from the receipt/invoice number lock ids so document creation and
// number allocation never contend on the same advisory lock
const DOCUMENT_TRANSACTION_LOCK_NAMESPACE = 12347;

/**
 * Serializes fiscal-document creation (receipt or invoice) for one transaction.
 * The "receipt OR invoice, never both" invariant is a cross-table rule no
 * single unique index can enforce, so every creation path must hold this lock
 * while it checks for an existing document and inserts the new one. Keep any
 * slow work (PDF rendering, email) outside the callback - the lock is held for
 * the whole transaction.
 */
export async function withDocumentTransactionLock<T>(
  transactionId: number,
  fn: (tx: TransactionClient) => Promise<T>
): Promise<T> {
  // Explicit timeout: under contention the advisory-lock wait can exceed
  // Prisma's 5 s interactive-transaction default and turn into spurious 500s
  return await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${DOCUMENT_TRANSACTION_LOCK_NAMESPACE}::int, ${transactionId}::int)`;
    return fn(tx);
  }, { timeout: 20_000, maxWait: 10_000 });
}
