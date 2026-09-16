import { AsyncLocalStorage } from 'async_hooks';

/**
 * Per-request tenant context, propagated through the async middleware chain via
 * AsyncLocalStorage. Prisma queries (through the tenant extension) read this to
 * scope/fail-closed; scripts and workers opt in via runAsTenant().
 */
const als = new AsyncLocalStorage<number | null>();

export const runWithTenantContext = <T>(tenantId: number | null, fn: () => T): T =>
  als.run(tenantId, fn);

/** Alias for scripts/workers: explicit "I am acting on behalf of tenant X". */
export const runAsTenant = <T>(tenantId: number, fn: () => T): T => als.run(tenantId, fn);

/** Current tenant id, or null when outside any tenant context. */
export const getTenantContext = (): number | null => als.getStore() ?? null;

/** Cloud multi-tenant mode flag. */
export const isCloudMode = (): boolean => process.env.CLOUD_MODE === '1';

/**
 * Resolve a tenant slug from the Host header.
 *
 * - Port stripped, lowercased.
 * - TENANT_SLUG env (single-tenant mode) always wins.
 * - Cloud mode: first DNS label is the slug (acme.assopos.cloud -> "acme").
 *   Hosts whose first label is a reserved "control plane" name (www/app/api,
 *   or the bare apex assopos.cloud / *.staging hosts) resolve to null, meaning
 *   "no tenant" — the middleware decides whether that's a 404 or a bypass.
 * - Non-cloud, no TENANT_SLUG: null (single-tenant on-prem doesn't need it).
 *
 * ponytail: naive first-label heuristic — intentional; subdomain = slug, keep
 * it documented if a deeper wildcard scheme (customer.staging.assopos.cloud)
 * ever lands.
 */
export const resolveSlugFromHost = (hostHeader: string | undefined): string | null => {
  if (process.env.TENANT_SLUG) return process.env.TENANT_SLUG.toLowerCase();
  if (!hostHeader) return null;

  const host = hostHeader.split(':')[0].trim().toLowerCase();
  if (!host) return null;

  const labels = host.split('.');
  const first = labels[0];

  // Bare hostname / apex domain (assopos.cloud) or IP: no slug.
  if (labels.length < 3) {
    // <slug>.localhost is the standard local/dev subdomain form — accept it.
    if (labels.length === 2 && labels[1] === 'localhost') return first;
    return null;
  }

  if (['www', 'app', 'api'].includes(first)) return null;

  return first;
};
