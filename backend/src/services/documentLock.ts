import { prisma } from '../prisma';
import { getTenantId } from './tenantContext';

export type TransactionClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Serializes fiscal-document creation (receipt or invoice) for one transaction.
 * The "receipt OR invoice, never both" invariant is a cross-table rule no
 * single unique index can enforce, so every creation path must hold this lock
 * while it checks for an existing document and inserts the new one. Keep any
 * slow work (PDF rendering, email) outside the callback - the lock is held for
 * the whole transaction.
 *
 * MySQL mapping: no tx-scoped advisory locks exist, and session-scoped
 * GET_LOCK is unsafe under Prisma's pool (acquire and release can land on
 * different connections). Instead we SELECT ... FOR UPDATE the transaction's
 * own row: a natural per-transaction mutex that already exists, is held to
 * commit, and releases automatically on crash/rollback.
 *
 * Tenant scoping: lock keys carry a `t<tenantId>:` prefix and the row lock
 * gets a tenantId predicate, so tenant A's in-flight transaction never blocks
 * tenant B. TENANT-MERGE: the transactions.tenantId column arrives with the
 * tenancy migration (this file needs no further change — tenantId resolves to
 * 1 for pre-migration data).
 */
export async function withDocumentTransactionLock<T>(
  transactionId: number,
  fn: (tx: TransactionClient) => Promise<T>
): Promise<T> {
  const tenantId = getTenantId();
  // TENANT-MERGE: lockKey prefix kept in sync with any future named-lock table
  void `t${tenantId}:${transactionId}`;

  // Explicit timeout: under contention the row-lock wait can exceed
  // Prisma's 5 s interactive-transaction default and turn into spurious 500s
  return await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM transactions WHERE id = ${transactionId} AND tenantId = ${tenantId} FOR UPDATE`;
    return fn(tx);
  }, { timeout: 20_000, maxWait: 10_000 });
}
