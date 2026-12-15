import { Request, Response, NextFunction } from 'express';
import { resolveSlugFromHost, isAdminHost, isCloudMode, runWithTenantContext } from '../services/tenantContext';
import { getTenantBySlug, isTenantBlocked } from '../services/tenantService';
import '../types';

// Paths that bypass tenant resolution (health probes only). /api/tenant-info
// is deliberately NOT here: it needs the resolved tenant (req.tenant) to
// answer, and unresolvable hosts must still 404 cleanly through the handler.
const BYPASS_PATHS = new Set(['/api/health', '/api/version']);

// Login endpoints may run WITHOUT a resolved tenant: on a not-yet-bound
// machine (apex domain, no x-tenant-slug) the owner's email login is what
// establishes the binding. Fail-open applies ONLY to these paths — everything
// else still 404s without a tenant.
const PASS_NULL_PATHS = new Set(['/api/users/login', '/api/users/login/totp']);

interface CacheEntry {
  tenant: { id: number; publicId: string; slug: string; name: string; status: string; accessUntil: Date | null } | null;
  expiresAt: number;
}

// In-process cache: hits 60s, negative lookups 10s (a just-created tenant is
// picked up within 10s while blocking slug-probing floods).
const tenantCache = new Map<string, CacheEntry>();
const HIT_TTL_MS = 60_000;
const MISS_TTL_MS = 10_000;

export const clearTenantCache = (): void => tenantCache.clear();

const getCachedTenant = async (slug: string) => {
  const cached = tenantCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) return cached.tenant;
  const tenant = await getTenantBySlug(slug);
  tenantCache.set(slug, {
    tenant,
    expiresAt: Date.now() + (tenant ? HIT_TTL_MS : MISS_TTL_MS),
  });
  return tenant;
};

/**
 * Tenant resolution middleware — mounted early (after correlation-id).
 *
 * Cloud mode (CLOUD_MODE=1): Host -> slug -> Tenant row (cached); 404 on
 * unknown or DISABLED; sets req.tenant/req.tenantId; runs the rest of the
 * chain inside AsyncLocalStorage so every Prisma call during the request
 * (through the tenant extension) sees the tenant context.
 *
 * Single-tenant mode (no CLOUD_MODE): no Host resolution, no DB lookup —
 * implied tenant id 1, still set as ALS context so the fail-closed extension
 * scopes writes.
 */
export const tenantMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  if (BYPASS_PATHS.has(req.path)) {
    // Bypassed endpoints get an empty (null) context — they must never touch
    // tenant-scoped models.
    return runWithTenantContext(null, next);
  }

  if (!isCloudMode()) {
    // Self-hosted: expose the implied tenant 1 on req as well — getTenantId()
    // throws "tenant context missing" without it (cloud mode sets it below).
    req.tenantId = 1;
    return runWithTenantContext(1, next);
  }

  // Platform-admin control plane (cloud mode only). /api/platform/* lives
  // exclusively on the admin host and runs OUTSIDE any tenant context; every
  // other path on the admin host is unknown. Fail-closed on all mismatches.
  const adminHost = isAdminHost(req.headers.host);
  const platformPath = req.path.startsWith('/api/platform');
  if (adminHost && platformPath) return runWithTenantContext(null, next);
  if (adminHost && !platformPath && !BYPASS_PATHS.has(req.path)) {
    return res.status(404).json({ error: 'Unknown tenant' });
  }

  // Machine binding (apex-domain cloud): the x-tenant-slug header, set by the
  // frontend after the owner's login and stored in localStorage, takes
  // precedence. Host-based subdomain resolution remains as the fallback.
  // The slug is re-validated against the DB like any other; a lying client
  // merely gets a different tenant CONTEXT — auth still enforces that the
  // JWT's tenantId matches it, so no data crosses tenants.
  const headerSlug = (req.headers['x-tenant-slug'] as string | undefined)?.trim().toLowerCase();
  const slug = headerSlug || resolveSlugFromHost(req.headers.host);
  if (!slug) {
    if (PASS_NULL_PATHS.has(req.path)) return runWithTenantContext(null, next);
    return res.status(404).json({ error: 'Unknown tenant' });
  }

  try {
    const tenant = await getCachedTenant(slug);
    if (!tenant) {
      if (PASS_NULL_PATHS.has(req.path)) return runWithTenantContext(null, next);
      return res.status(404).json({ error: 'Unknown tenant' });
    }
    if (isTenantBlocked(tenant)) return res.status(404).json({ error: 'Unknown tenant' });
    req.tenant = tenant;
    req.tenantId = tenant.id;
    return runWithTenantContext(tenant.id, next);
  } catch (error) {
    // Lookup failed (DB down / Tenant model not merged). Fail closed in
    // cloud mode: never serve a request without a resolved tenant.
    console.error('Tenant resolution failed:', error instanceof Error ? error.message : error);
    return res.status(503).json({ error: 'Tenant resolution unavailable' });
  }
};

/**
 * Throwing accessor for handlers/services: guaranteed tenant id or 500.
 * Contract for post-merge code (tenant-scoped lookups etc.).
 */
export const getTenantId = (req: Request): number => {
  const id = req.tenantId;
  if (id === undefined) {
    const err = new Error('tenant context missing on request') as Error & { status?: number };
    err.status = 500;
    throw err;
  }
  return id;
};
