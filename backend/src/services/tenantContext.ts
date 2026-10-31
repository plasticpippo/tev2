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

/**
 * Thrown when code touches tenant-scoped data without an ALS tenant context.
 * Fail-closed contract (mirrors the Prisma extension's TenantContextRequiredError):
 * a missing context must never silently fall back to tenant 1 (pentest F-07).
 */
export class TenantContextMissingError extends Error {
  constructor() {
    super('tenant context required — wrap in runAsTenant/runWithTenantContext');
    this.name = 'TenantContextMissingError';
  }
}

/**
 * Current tenant id. Fail-closed (pentest F-07): in cloud mode a missing/null
 * context THROWS — silent fallback to tenant 1 would scope cross-tenant writes.
 * Mirrors the Prisma extension's contract exactly (scopeArgs is fail-closed in
 * cloud mode, pass-through in single-tenant mode): non-cloud has exactly one
 * tenant and tenantMiddleware always sets context 1, so a missing store there
 * resolves to the same 1 (reachable only from module-init/test code).
 * Legitimately null-context cloud work (health probes, pre-binding login,
 * workers) must wrap in runAsTenant(<explicit id>).
 */
export const getTenantContext = (): number => {
  const tenantId = als.getStore();
  if (tenantId !== null && tenantId !== undefined) return tenantId;
  if (isCloudMode()) throw new TenantContextMissingError();
  return 1;
};

/** Cloud multi-tenant mode flag. */
export const isCloudMode = (): boolean => process.env.CLOUD_MODE === '1';

/** Reserved "control plane" first labels — never tenant slugs. */
export const RESERVED_HOST_LABELS = ['www', 'app', 'api', 'admin'];

/**
 * Resolve a tenant slug from the Host header.
 *
 * - Port stripped, lowercased.
 * - TENANT_SLUG env (single-tenant mode) always wins.
 * - Cloud mode: with a non-empty TENANT_DOMAIN_SUFFIX, the subdomain is the
 *   slug, but ONLY when the host is exactly <slug><suffix> or <slug>.localhost
 *   for dev. Accepting any TLD meant `Host: alpha.evil.com` resolved to tenant
 *   alpha — attacker-controlled hosts got a valid tenant context.
 *   An EMPTY TENANT_DOMAIN_SUFFIX (single-domain mode) disables host-based
 *   resolution entirely: x-tenant-slug header binding is the only cloud path.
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

  // Empty suffix = single-domain mode: no non-localhost host ever resolves;
  // x-tenant-slug header binding is the only cloud path.
  const suffix = (process.env.TENANT_DOMAIN_SUFFIX || '').toLowerCase();
  if (!suffix) return null;
  return host === `${first}${suffix}` ? first : null;
};

/**
 * True when the Host header is the platform-admin control-plane host:
 * ADMIN_URL (when set), admin.localhost for dev, or admin<TENANT_DOMAIN_SUFFIX>
 * when the suffix is non-empty. Port-stripped/lowercased like slug resolution.
 */
export const isAdminHost = (hostHeader: string | undefined): boolean => {
  if (!hostHeader) return false;
  const host = hostHeader.split(':')[0].trim().toLowerCase();
  if (!host) return false;
  const adminUrl = (process.env.ADMIN_URL || '').toLowerCase();
  if (adminUrl && host === adminUrl) return true;
  if (host === 'admin.localhost') return true;
  const suffix = (process.env.TENANT_DOMAIN_SUFFIX || '').toLowerCase();
  return !!suffix && host === `admin${suffix}`;
};
