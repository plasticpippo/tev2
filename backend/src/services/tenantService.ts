import { prisma } from '../prisma';

/**
 * Tenant row access. The Tenant model arrives with the tenant-schema merge
 * (this worktree's prisma client doesn't have it yet), so all access goes
 * through a locally-typed thin accessor instead of prisma.tenant — keeps
 * tsc green pre-merge with zero @ts-ignore.
 */
interface TenantModel {
  findUnique(args: { where: { slug: string } | { publicId: string } }): Promise<TenantRow | null>;
  findFirst(args: { where: { slug: string } }): Promise<TenantRow | null>;
}

const tenantModel = (): TenantModel | null =>
  (prisma as unknown as { tenant?: TenantModel }).tenant ?? null;

export const TENANT_STATUS = { ACTIVE: 'ACTIVE', DISABLED: 'DISABLED', ARCHIVED: 'ARCHIVED' } as const;

export interface TenantRow {
  id: number;
  /** Public identifier exposed at trust boundaries (JWT tenantId claim, API). */
  publicId: string;
  slug: string;
  name: string;
  status: string;
  /** Access window: when in the past the tenant is locked out. Null = no expiry. */
  accessUntil: Date | null;
  /** When the tenant was archived (export-first offboarding). Null = never. */
  archivedAt?: Date | null;
}

/**
 * Pure access decision: DISABLED/ARCHIVED tenants and tenants whose
 * accessUntil has passed are indistinguishable from unknown tenants (same
 * 404 'Unknown tenant' response — no tenant-exists oracle). Exported for
 * unit testing.
 */
export const isTenantBlocked = (
  tenant: Pick<TenantRow, 'status' | 'accessUntil'> | null,
  now: Date = new Date()
): boolean => {
  if (!tenant) return true;
  if (tenant.status === TENANT_STATUS.DISABLED || tenant.status === TENANT_STATUS.ARCHIVED) return true;
  // undefined (field absent, e.g. test mocks / pre-migration rows) = no expiry, same as null
  return tenant.accessUntil != null && tenant.accessUntil.getTime() <= now.getTime();
};

export const getTenantBySlug = async (slug: string): Promise<TenantRow | null> => {
  const model = tenantModel();
  if (!model) {
    // Pre-merge: no Tenant model in this worktree's client. Single-tenant
    // deployments never hit this path (middleware bypasses resolution);
    // cloud mode without the Tenant model is a deployment error.
    throw new Error('Tenant model unavailable — tenant schema not merged');
  }
  return model.findUnique({ where: { slug } });
};

/** Raw (unscoped) lookup by id — the Tenant table is global, not tenant-owned. */
export const getTenantById = async (id: number): Promise<TenantRow | null> => {
  const model = tenantModel();
  if (!model) return null;
  return (model as any).findUnique({ where: { id } }) as Promise<TenantRow | null>;
};

/** Raw (unscoped) lookup by publicId — the Tenant table is global, not tenant-owned. */
export const getTenantByPublicId = async (publicId: string): Promise<TenantRow | null> => {
  const model = tenantModel();
  if (!model) return null;
  return model.findUnique({ where: { publicId } });
};
