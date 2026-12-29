/**
 * GDPR erasure (Art. 17): individual (user/customer) and tenant-wide
 * anonymization with pseudonymous tombstones.
 *
 * Tenancy lane: tenant-owned writes run inside runAsTenant + $transaction via
 * the scoped `db` proxy; the ONLY unscoped access is the global `Tenant` row
 * (status recheck) and `ErasureLog` tombstone writes — both non-TENANT_MODELS,
 * same control-plane license as platformService (allowlisted in
 * semgrep/tenancy.yml). Audit logs are NOT anonymized (Recital 65 /
 * purpose-limited legal-interest records) — the tombstone documents that.
 *
 * Everything is a deterministic write to fixed erased values, so re-running
 * any of it converges (idempotent) — this is also what scrubs a restored
 * whole-DB backup on the sweep's next tick.
 */
import { prisma } from '../prisma';
import { db } from '../db';
import { Prisma } from '@prisma/client';
import { runAsTenant } from './tenantContext';
import { logWarn } from '../utils/logger';
import { recordAudit } from './platformService';
import { createHash } from 'crypto';

class ErasureError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Locally-typed accessors for the two GLOBAL tables this service touches. */
interface TenantRowLite {
  id: number;
  publicId: string;
  status: string;
  name: string;
}
const tenantAccessor = (): {
  findUnique(args: { where: { id: number } }): Promise<TenantRowLite | null>;
} => (prisma as unknown as { tenant: { findUnique(args: { where: { id: number } }): Promise<TenantRowLite | null> } }).tenant;
const erasureLogAccessor = (): {
  findFirst(args: { where: Record<string, unknown> }): Promise<unknown | null>;
  create(args: { data: Record<string, unknown> }): Promise<unknown>;
} => (prisma as unknown as {
  erasureLog: {
    findFirst(args: { where: Record<string, unknown> }): Promise<unknown | null>;
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
}).erasureLog;

/**
 * Junk credential stored in the (non-null) User.password column — NOT a valid
 * bcrypt hash, so comparePassword always fails. Fixed value = idempotent.
 */
export const ERASED_CREDENTIAL = '$2b$10$erased-no-login-possible-erased-user-account-xXxXxXxX';
export const ERASED_USER_NAME = 'Erased User';
export const ERASED_TOMBSTONE_DETAILS = 'models=user+customer+snapshots; auditLogsExempt=true';

export const isErasedEmail = (email: string | null | undefined): boolean =>
  !!email && email.endsWith('@erased.invalid');

/**
 * Customers carry no publicId column — their pseudonymous tombstone ref is a
 * deterministic sha256 hash of the internal id (never a name/email; stable so
 * a re-run cannot collide with a real subject).
 */
export const customerPseudonymousRef = (tenantId: number, customerId: number): string =>
  createHash('sha256').update(`customer:${tenantId}:${customerId}`).digest('hex');

/**
 * Tombstone write (fire-and-forget like recordAudit: an INSERT failure must
 * not fail an erasure that already happened).
 */
const writeTombstone = async (data: {
  scope: 'TENANT' | 'USER' | 'CUSTOMER';
  tenantId: number | null;
  pseudonymousRef: string;
  performedBy: string;
  details?: string | null;
}): Promise<void> => {
  try {
    await erasureLogAccessor().create({ data });
  } catch (err) {
    logWarn(`[erasure] tombstone write failed: ${err instanceof Error ? err.message : err}`);
  }
};

/**
 * Anonymize one user: PII → deterministic erased values, publicId KEPT (it is
 * the pseudonym the tombstone references). tokensRevokedAt → now kills every
 * live JWT (tokenBlacklistService revocation check). Denormalized userName
 * snapshots on the user's rows → 'Erased User' (financial columns untouched).
 * Idempotent: a second run is a no-op (already-erased guard).
 */
export const anonymizeUser = async (tenantId: number, userId: number, performedBy: string): Promise<void> => {
  await runAsTenant(tenantId, () =>
    db.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) throw new ErasureError(404, 'User not found');

      // Idempotency: already erased (double click / restored backup) → no-op.
      if (isErasedEmail(user.email)) return;

      await tx.user.update({
        where: { id: userId },
        data: {
          email: `erased_${user.publicId}@erased.invalid`,
          username: `erased_${user.publicId}`,
          name: 'Deleted User',
          password: ERASED_CREDENTIAL,
          pin: null,
          totpSecret: null,
          totpEnabled: false,
          tokensRevokedAt: new Date(),
        },
      });

      // Denormalized name snapshots on rows the user touched — filtered by
      // userId so OTHER users' rows keep their attribution.
      await tx.transaction.updateMany({ where: { userId }, data: { userName: ERASED_USER_NAME } });
      await tx.stockAdjustment.updateMany({ where: { userId }, data: { userName: ERASED_USER_NAME } });
      await tx.orderActivityLog.updateMany({ where: { userId }, data: { userName: ERASED_USER_NAME } });

      await writeTombstone({
        scope: 'USER',
        tenantId,
        pseudonymousRef: user.publicId,
        performedBy,
        details: ERASED_TOMBSTONE_DETAILS,
      });
    })
  );
};

/**
 * Anonymize one customer: every PII column → null, name → 'Deleted Customer'
 * (non-null column), notes → null, deletedAt set. Financial rows
 * (receipts/invoices) keep their totals untouched.
 */
export const anonymizeCustomer = async (tenantId: number, customerId: number, performedBy: string): Promise<void> => {
  await runAsTenant(tenantId, () =>
    db.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({ where: { id: customerId } });
      if (!customer) throw new ErasureError(404, 'Customer not found');

      // Idempotency: already erased → no-op.
      if (isErasedEmail(customer.email) || customer.name === 'Deleted Customer') return;

      await tx.customer.update({
        where: { id: customerId },
        data: {
          name: 'Deleted Customer',
          email: null,
          phone: null,
          vatNumber: null,
          fiscalCode: null,
          address: null,
          city: null,
          postalCode: null,
          country: null,
          notes: null,
          deletedAt: new Date(),
        },
      });

      // The customer's PII also lives denormalized in document snapshots —
      // scrub them (tenant scope via runAsTenant).
      // shortcut: issued PDFs are NOT deleted — fiscal retention may legally require issued documents; PDF removal is an operator decision.
      await tx.receipt.updateMany({ where: { customerId }, data: { customerSnapshot: Prisma.DbNull } });
      await tx.invoice.updateMany({ where: { customerId }, data: { customerSnapshot: Prisma.DbNull } });

      await writeTombstone({
        scope: 'CUSTOMER',
        tenantId,
        pseudonymousRef: customerPseudonymousRef(tenantId, customerId),
        performedBy,
        details: ERASED_TOMBSTONE_DETAILS,
      });
    })
  );
};

/**
 * Tenant-wide erasure for the retention sweep: anonymize every User/Customer,
 * null the free-text note columns, sweep denormalized userName snapshots,
 * delete operational residue (queues/revoked tokens). One atomic transaction
 * per tenant. Idempotent by construction (deterministic values + tombstone
 * guard) — safe to re-run on a restored whole-DB backup. Returns false when
 * the tenant no longer qualifies (reactivated / missing).
 */
export const eraseTenantData = async (tenantId: number, retentionDays: number | null, performedBy = 'sweep'): Promise<boolean> => {
  const accessor = tenantAccessor();
  const tenant = await accessor.findUnique({ where: { id: tenantId } });
  if (!tenant) return false;

  const erased = await runAsTenant(tenantId, () =>
    db.$transaction(async (tx) => {
      // ponytail: in-txn status recheck for the sweep-vs-reactivation race;
      // serializable isolation only if a real race is observed (the residual
      // window yields a reactivated-but-emptied tenant, which the reactivation
      // UX must warn about anyway).
      const fresh = await accessor.findUnique({ where: { id: tenantId } });
      if (!fresh || fresh.status !== 'ARCHIVED') return 'skipped';

      // Already erased (restored backup / second tick): the tombstone exists
      // → deterministic writes still re-apply (scrubbing resurrected rows)
      // but no second tombstone/audit is written.
      const alreadyErased = await erasureLogAccessor().findFirst({
        where: { scope: 'TENANT', pseudonymousRef: tenant.publicId },
      });

      // Users: per-row deterministic pseudonyms (unique columns need the
      // publicId); publicId KEPT.
      const users = await tx.user.findMany({ select: { id: true, publicId: true } });
      for (const user of users) {
        await tx.user.update({
          where: { id: user.id },
          data: {
            email: `erased_${user.publicId}@erased.invalid`,
            username: `erased_${user.publicId}`,
            name: 'Deleted User',
            password: ERASED_CREDENTIAL,
            pin: null,
            totpSecret: null,
            totpEnabled: false,
            tokensRevokedAt: new Date(),
          },
        });
      }

      // Customers: one scoped updateMany — same treatment for every row.
      await tx.customer.updateMany({
        data: {
          name: 'Deleted Customer',
          email: null,
          phone: null,
          vatNumber: null,
          fiscalCode: null,
          address: null,
          city: null,
          postalCode: null,
          country: null,
          notes: null,
          deletedAt: new Date(),
        },
      });

      // Free-text notes staff fill with names/phones — blanket null (fiscal
      // columns untouched; aggregate integrity preserved).
      await tx.invoice.updateMany({ data: { notes: null, internalNotes: null } });
      await tx.receipt.updateMany({ data: { notes: null, internalNotes: null } });
      // Snapshot sweep: customer PII denormalized into every document.
      // shortcut: issued PDFs are NOT deleted — fiscal retention may legally require issued documents; PDF removal is an operator decision.
      await tx.receipt.updateMany({ data: { customerSnapshot: Prisma.DbNull } });
      await tx.invoice.updateMany({ data: { customerSnapshot: Prisma.DbNull } });
      await tx.costHistory.updateMany({ data: { notes: null } });
      await tx.inventoryCount.updateMany({ data: { notes: null } });
      await tx.inventoryCountItem.updateMany({ data: { notes: null } });
      await tx.varianceReportItem.updateMany({ data: { notes: null } });

      // Denormalized userName snapshots — whole tenant, unfiltered (scoped by
      // the tenant proxy): every row becomes one 'Erased User' bucket.
      await tx.transaction.updateMany({ data: { userName: ERASED_USER_NAME } });
      await tx.stockAdjustment.updateMany({ data: { userName: ERASED_USER_NAME } });
      await tx.orderActivityLog.updateMany({ data: { userName: ERASED_USER_NAME } });

      // Operational residue — no fiscal or evidentiary value.
      await tx.revokedToken.deleteMany({});
      await tx.emailQueue.deleteMany({});
      await tx.receiptGenerationQueue.deleteMany({});
      await tx.invoiceGenerationQueue.deleteMany({});

      if (!alreadyErased) {
        await writeTombstone({
          scope: 'TENANT',
          tenantId,
          pseudonymousRef: tenant.publicId,
          performedBy,
          details: `retentionDays=${retentionDays ?? 'n/a'}; ${ERASED_TOMBSTONE_DETAILS}`,
        });
      }
      return alreadyErased ? 'already' : 'erased';
    })
  );

  if (erased === 'erased') {
    await recordAudit({ action: 'TENANT_ERASED', tenantId, tenantName: tenant.name, detail: `retentionDays=${retentionDays ?? 'n/a'}` });
  }
  return erased === 'skipped' ? false : true;
};
