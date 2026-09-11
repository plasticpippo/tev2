// Minimal tenant context stub so worker/scheduler fan-out compiles before the
// tenancy branch lands. Same API surface as backend/src/services/tenantContext.ts.
// TENANT-MERGE: replace with the real tenantContext.ts (AsyncLocalStorage wrapper).
import { AsyncLocalStorage } from 'async_hooks';

const als = new AsyncLocalStorage<{ tenantId: number }>();

export function runAsTenant<T>(tenantId: number, fn: () => Promise<T> | T): Promise<T> | T {
  return als.run({ tenantId }, fn);
}

// Alias kept for callers that use the alternate name.
export const runWithTenantContext = runAsTenant;

export function getTenantContext(): { tenantId: number } | undefined {
  return als.getStore();
}

// TENANT-MERGE: once the Tenant model exists this should return the real id;
// pre-schema deployments and background jobs run as the legacy single tenant.
export function getTenantId(): number {
  return getTenantContext()?.tenantId ?? 1;
}
