import { PrismaClient } from '@prisma/client';
import { getTenantContext, isCloudMode } from '../services/tenantContext';

/**
 * All models that carry tenantId — i.e. every model in schema.prisma except
 * Tenant itself. Static list by design (the schema is fixed at migration
 * time); the tenant-schema merge adds tenantId to each of these.
 *
 * NOTE: models NOT in this list are unscoped — keep in sync when models are
 * added. Currently 39 tenant-owned models + Tenant = 40 total.
 */
export const TENANT_MODELS = [
  'User', 'RevokedToken', 'Product', 'ProductVariant', 'StockConsumption',
  'StockConsumptionVersion', 'StockConsumptionLedger', 'Category', 'Transaction',
  'TransactionItem', 'Room', 'Table', 'TableCheck', 'Tab', 'Till',
  'StockItem', 'StockAdjustment', 'OrderActivityLog', 'Settings', 'TaxRate',
  'DailyClosing', 'OrderSession', 'VariantLayout', 'SharedLayout',
  'SharedLayoutPosition', 'Customer', 'Receipt', 'EmailQueue', 'ReceiptAuditLog',
  'ReceiptGenerationQueue', 'Invoice', 'InvoiceGenerationQueue', 'CostHistory',
  'InventoryCount', 'InventoryCountItem', 'VarianceReport', 'VarianceReportItem',
  'TransactionAuditLog', 'BackupJob', 'PasswordResetToken', 'Device',
] as const;

const SCOPED_OPS = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
  'count', 'aggregate', 'groupBy',
  'create', 'createMany',
  'update', 'updateMany', 'delete', 'deleteMany', 'upsert',
]);

export class TenantContextRequiredError extends Error {
  constructor(model: string, operation: string) {
    super(`tenant context required (model=${model}, op=${operation}) — wrap in runWithTenantContext/runAsTenant`);
    this.name = 'TenantContextRequiredError';
  }
}

type AnyArgs = { data?: Record<string, unknown>; where?: { AND?: unknown[] } & Record<string, unknown>; operation?: string };

/**
 * Applies tenant scoping to a single model operation's args. FAIL-CLOSED in
 * cloud mode; single-tenant mode (no CLOUD_MODE) passes through untouched —
 * there is exactly one tenant there, and post-merge on-prem rows keep working
 * without noisy tenantId=1 filters (auth/middleware still enforce tenancy).
 *
 * Cloud mode: ALS tenant context is required; missing context throws.
 */
export const scopeArgs = (model: string, operation: string, args: AnyArgs): void => {
  if (!isCloudMode()) return; // single-tenant pass-through

  // getTenantContext is fail-closed (throws TenantContextMissingError when
  // unbound); rethrow as our typed error so callers can match on it.
  const requireTenantId = (): number => {
    try {
      return getTenantContext();
    } catch {
      throw new TenantContextRequiredError(model, operation);
    }
  };

  if (operation === 'create' || operation === 'createMany') {
    const tenantId = requireTenantId();
    const callerTenant = args.data?.tenantId;
    if (callerTenant !== undefined && Number(callerTenant) !== tenantId) {
      throw new Error(`tenant mismatch: caller set tenantId=${callerTenant}, context=${tenantId}`);
    }
    args.data!.tenantId = tenantId;
    return;
  }

  const tenantId = requireTenantId();

  if (operation === 'findUnique' || operation === 'findUniqueOrThrow') {
    // unique where clauses can't carry tenantId -> rewrite to findFirst with
    // AND filter; result nullability unchanged for callers.
    args.operation = operation === 'findUniqueOrThrow' ? 'findFirstOrThrow' : 'findFirst';
    args.where = { AND: [args.where, { tenantId }] } as AnyArgs['where'];
    return;
  }

  const flatMerge = (where: AnyArgs['where']) => {
    // Unique-where ops (delete/update) reject nested AND wrappers — merge
    // tenantId flat next to the caller's unique selector instead.
    const merged: Record<string, unknown> = { ...(where as Record<string, unknown>), tenantId };
    if (where && 'AND' in where && Array.isArray(where.AND)) {
      const filters = where.AND.filter(Boolean).filter((f) => !f || (f as Record<string, unknown>).tenantId === undefined);
      if (filters.length) merged.AND = filters;
    }
    return merged as AnyArgs['where'];
  };

  args.where = args.where
    ? flatMerge(args.where)
    : ({ tenantId } as AnyArgs['where']);
};

/**
 * Wraps a model delegate so every scoped operation passes through scopeArgs.
 */
const wrapModel = (model: string, delegate: Record<string, unknown>): Record<string, unknown> =>
  new Proxy(delegate, {
    get(target, prop, receiver) {
      const op = String(prop);
      const original = Reflect.get(target, prop, target);
      if (typeof original !== 'function' || !SCOPED_OPS.has(op)) {
        return typeof original === 'function' ? original.bind(target) : original;
      }
      return (...callArgs: unknown[]) => {
        const args = (callArgs[0] ?? {}) as AnyArgs;
        scopeArgs(model, op, args);
        // findUnique -> findFirst rewrite: call the rewritten operation
        const targetOp = (args as { operation?: string }).operation ?? op;
        if (targetOp !== op) {
          const rewritten = { ...args } as Record<string, unknown>;
          delete rewritten.operation;
          return (target[targetOp] as (...a: unknown[]) => unknown)(rewritten);
        }
        // Always pass args: scopeArgs injected the tenant predicate into it
        // (even when the caller passed none) — dropping it here on zero-arg
        // calls would leak all tenants' rows (probed: probe-zero-arg.mjs).
        return original.call(target, args);
      };
    },
  });

/**
 * Fail-closed tenant scoping around a Prisma client.
 *
 * Implemented as a Proxy (not $extends) so that:
 *  - it composes transparently with interactive transactions taken from the
 *    SAME delegate object ($transaction passes `this` model delegates through);
 *  - jest mockDeep clients (whose $extends returns undefined) pass through
 *    unchanged, keeping existing unit tests working.
 *
 * Transaction note (verified empirically on Prisma 5.22): interactive
 * transactions are scoped at the ROOT — `$transaction(async (tx) => ...)`
 * wraps the callback so `tx` is itself a tenant-scoped proxy (same
 * wrapModel/model-cache machinery as the top-level client). Prisma's itx tx
 * client does NOT inherit the outer client's proxies, so without this wrap
 * every model call inside the itx callback was unscoped. Batch/array
 * $transaction calls pass through unchanged. $queryRaw is never covered —
 * fiscal code uses tenantScopedRaw from the tenant-schema merge.
 */
// Builds a tenant-scoped proxy around any Prisma-shaped client (the top-level
// client or an interactive-transaction tx client). No $extends probe here:
// mockDeep test doubles must never reach this — buildTenantScopedPrisma
// filters them out before calling; real itx clients pass through fine.
const scopedClientProxy = (target: Record<string, unknown>): PrismaClient => {
  const modelCache = new Map<string, Record<string, unknown>>();

  // Prisma exposes models as lowercase properties (db.user) while the schema
  // (and our list) uses PascalCase — match case-insensitively.
  const lowerSet = new Set((TENANT_MODELS as readonly string[]).map((m) => m.toLowerCase()));

  return new Proxy(target, {
    get(t, prop: string | symbol, receiver) {
      if (typeof prop !== 'string') return Reflect.get(t, prop, receiver);
      if (prop === '$transaction' && typeof Reflect.get(t, prop) === 'function') {
        const raw = Reflect.get(t, prop) as (...a: unknown[]) => unknown;
        return (...callArgs: unknown[]) => {
          if (typeof callArgs[0] !== 'function') return raw.apply(t, callArgs); // batch/array form
          const [cb, ...rest] = callArgs as [(tx: unknown) => unknown, ...unknown[]];
          return raw.call(
            t,
            (tx: unknown) => cb(scopedClientProxy(tx as Record<string, unknown>)),
            ...rest,
          );
        };
      }
      if (!lowerSet.has(prop.toLowerCase())) {
        const v = Reflect.get(t, prop, receiver);
        return typeof v === 'function' ? v.bind(t) : v;
      }
      const model = prop.charAt(0).toUpperCase() + prop.slice(1);
      let delegate = modelCache.get(prop);
      if (!delegate) {
        delegate = wrapModel(model, Reflect.get(t, prop) as Record<string, unknown>);
        modelCache.set(prop, delegate);
      }
      return delegate;
    },
  }) as unknown as PrismaClient;
};

export const buildTenantScopedPrisma = (basePrisma: PrismaClient): PrismaClient => {
  // Test doubles: mockDeep's $extends is a jest fn returning undefined —
  // pass the mock through untouched so unit tests keep working.
  if (typeof (basePrisma as unknown as { $extends?: unknown }).$extends === 'function') {
    const probe = (basePrisma as unknown as { $extends: (e: unknown) => unknown }).$extends({});
    if (probe === undefined) return basePrisma;
  }
  return scopedClientProxy(basePrisma as unknown as Record<string, unknown>);
};
