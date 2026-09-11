import { prisma } from '../prisma';

export interface TenantRow {
  id: number;
  timezone: string;
}

/**
 * Lists ACTIVE tenant ids for background fan-out (scheduler, queue workers).
 * TENANT-MERGE: the Tenant model arrives with the tenancy migration; until
 * then this returns [1] so the code runs single-tenant unchanged.
 * ponytail: (prisma as any) because the model doesn't exist in this tree yet.
 */
export async function listActiveTenants(): Promise<TenantRow[]> {
  const tenants = await (prisma as any).tenant?.findMany({
    where: { status: 'ACTIVE' },
    select: { id: true, timezone: true },
  });

  if (Array.isArray(tenants) && tenants.length > 0) {
    return tenants;
  }

  // Model absent (pre-migration) or no tenants seeded: legacy single tenant.
  return [{ id: 1, timezone: 'Europe/Rome' }];
}
