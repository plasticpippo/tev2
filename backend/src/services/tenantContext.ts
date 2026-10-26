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

/** Reserved "control plane" first labels — never tenant slugs. */
export const RESERVED_HOST_LABELS = ['www', 'app', 'api', 'admin'];

/**
 * Resolve a tenant slug from the Host header.
 *
 * - Port stripped, lowercased.
 * - TENANT_SLUG env (single-tenant mode) always wins.
 * - Cloud mode: subdomain is the slug, but ONLY under an allowlisted domain
 *   suffix (TENANT_DOMAIN_SUFFIX, default .assopos.cloud) or <slug>.localhost
 *   for dev. Accepting any TLD meant `Host: alpha.evil.com` resolved to tenant
 *   alpha — attacker-controlled hosts got a valid tenant context.
 *   Hosts whose first label is a reserved "control plane" name (www/app/api/admin,
 *   or the bare apex assopos.cloud / *.staging hosts) resolve to null, meaning
 *   "no tenant" — the middleware decides whether that's a 404 or a bypass.
 * - Non-cloud, no TENANT_SLUG: null (single-tenant on-prem doesn't need it).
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
    // <slug>.localhost is the standard local/dev subdomain form — accept it,
    // but control-plane names (admin.localhost) never resolve to a tenant.
    if (labels.length === 2 && labels[1] === 'localhost') {
      return RESERVED_HOST_LABELS.includes(first) ? null : first;
    }
    return null;
  }

  if (RESERVED_HOST_LABELS.includes(first)) return null;

  const suffix = (process.env.TENANT_DOMAIN_SUFFIX || '.assopos.cloud').toLowerCase();
  return host === `${first}${suffix}` ? first : null;
};

/**
 * True when the Host header is the platform-admin control-plane host
 * (admin<TENANT_DOMAIN_SUFFIX>, default admin.assopos.cloud, or
 * admin.localhost for dev). Port-stripped/lowercased like slug resolution.
 */
export const isAdminHost = (hostHeader: string | undefined): boolean => {
  if (!hostHeader) return false;
  const host = hostHeader.split(':')[0].trim().toLowerCase();
  if (!host) return false;
  const suffix = (process.env.TENANT_DOMAIN_SUFFIX || '.assopos.cloud').toLowerCase();
  return host === `admin${suffix}` || host === 'admin.localhost';
};
