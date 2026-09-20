import { prisma } from '../prisma';

/**
 * Tenant row access. The Tenant model arrives with the tenant-schema merge
 * (this worktree's prisma client doesn't have it yet), so all access goes
 * through a locally-typed thin accessor instead of prisma.tenant — keeps
 * tsc green pre-merge with zero @ts-ignore.
 */
interface TenantModel {
  findUnique(args: { where: { slug: string } }): Promise<{
    id: number;
    slug: string;
    name: string;
    status: string;
  } | null>;
  findFirst(args: { where: { slug: string } }): Promise<{
    id: number;
    slug: string;
    name: string;
    status: string;
  } | null>;
}

const tenantModel = (): TenantModel | null =>
  (prisma as unknown as { tenant?: TenantModel }).tenant ?? null;

export const TENANT_STATUS = { ACTIVE: 'ACTIVE', DISABLED: 'DISABLED' } as const;

export interface TenantRow {
  id: number;
  slug: string;
  name: string;
  status: string;
}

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
