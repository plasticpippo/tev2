import { prisma } from './prisma';
import { buildTenantScopedPrisma } from './tenancy/prismaTenantExtension';

/**
 * Tenant-scoped Prisma client. Services/handlers import `db` from here
 * (codemod: scripts/adopt-db.ts); workers/scripts wrap their work in
 * runAsTenant() from services/tenantContext and use db the same way.
 *
 * All model calls route through the fail-closed tenancy wrapper (see
 * tenancy/prismaTenantExtension.ts). $queryRaw is NOT tenant-scoped — use
 * tenantScopedRaw from the tenant-schema merge for raw fiscal queries.
 */
export const db = buildTenantScopedPrisma(prisma);
