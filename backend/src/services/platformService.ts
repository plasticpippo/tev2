/**
 * Platform console service — the ONLY sanctioned cross-tenant Prisma access
 * (semgrep base-client-use allowlist). Everything here is control-plane:
 * tenant CRUD, expiry windows, admin password resets. Every mutation clears
 * the tenant middleware cache so blocked/unblocked states apply immediately.
 */
import { prisma } from '../prisma';
import { hashPassword } from '../utils/password';
import { runAsTenant } from './tenantContext';
import { clearTenantCache } from '../middleware/tenant';
import { logWarn } from '../utils/logger';
import { buildTenantExport, TENANT_EXPORT_MODELS } from './tenantExport';

/** Slugs that collide with control-plane hosts — never tenant-assignable. */
export const RESERVED_SLUGS = ['admin', 'www', 'app', 'api'];
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

class PlatformError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const requireTenantModel = () => {
  const model = (prisma as unknown as Record<string, unknown>).tenant as
    | Record<string, Function>
    | undefined;
  if (!model) {
    throw new PlatformError(503, 'Tenant model unavailable — run the tenancy migration first');
  }
  return model;
};

export interface TenantListItem {
  /** Public UUID identifier — wire format; Int PK stays internal. */
  id: string;
  slug: string;
  name: string;
  timezone: string;
  status: string;
  accessUntil: Date | null;
  /** Set when the tenant is ARCHIVED (operator sees the offboarding state). */
  archivedAt: Date | null;
  createdAt: Date;
  staffCount: number;
  admins: { id: string; username: string; name: string; email: string | null }[];
  /** Most recent activity across Transaction.createdAt / OrderSession.updatedAt. */
  lastUsedAt: Date | null;
}

export const listTenants = async (): Promise<TenantListItem[]> => {
  const model = requireTenantModel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tenants: any[] = await (model as any).findMany({
    orderBy: { id: 'asc' },
  });

  const [staffCounts, admins, txMax, sessionMax] = await Promise.all([
    prisma.user.groupBy({ by: ['tenantId'], _count: { _all: true } }),
    prisma.user.findMany({
      where: { role: 'Admin' },
      select: { id: true, publicId: true, username: true, name: true, email: true, tenantId: true },
    }),
    prisma.transaction.groupBy({ by: ['tenantId'], _max: { createdAt: true } }),
    prisma.orderSession.groupBy({ by: ['tenantId'], _max: { updatedAt: true } }),
  ]);

  const staffByTenant = new Map(staffCounts.map((g) => [g.tenantId, g._count._all]));
  const adminsByTenant = new Map<number, typeof admins>();
  for (const a of admins) {
    const list = adminsByTenant.get(a.tenantId) ?? [];
    list.push(a);
    adminsByTenant.set(a.tenantId, list);
  }
  // Merge the two activity groupBys: lastUsedAt = max(tx.createdAt, session.updatedAt).
  const lastUsedByTenant = new Map<number, Date>();
  for (const g of txMax) {
    if (g._max.createdAt) lastUsedByTenant.set(g.tenantId, g._max.createdAt);
  }
  for (const g of sessionMax) {
    if (!g._max.updatedAt) continue;
    const prev = lastUsedByTenant.get(g.tenantId);
    if (!prev || g._max.updatedAt > prev) lastUsedByTenant.set(g.tenantId, g._max.updatedAt);
  }

  return tenants.map((t) => ({
    id: t.publicId,
    slug: t.slug,
    name: t.name,
    timezone: t.timezone,
    status: t.status,
    accessUntil: t.accessUntil,
    archivedAt: t.archivedAt ?? null,
    createdAt: t.createdAt,
    staffCount: staffByTenant.get(t.id) ?? 0,
    admins: (adminsByTenant.get(t.id) ?? []).map(({ publicId, username, name, email }) => ({ id: publicId, username, name, email })),
    lastUsedAt: lastUsedByTenant.get(t.id) ?? null,
  }));
};

/**
 * Append one platform audit row. Fire-and-forget by contract: an audit INSERT
 * failure must never fail the API response. ponytail: no retry/queue — rows
 * can be lost if the DB write fails right then.
 */
export const recordAudit = async (e: {
  action: string;
  tenantId?: number | null;
  tenantName?: string | null;
  detail?: string | null;
}): Promise<void> => {
  try {
    await prisma.platformAuditLog.create({
      data: {
        action: e.action,
        tenantId: e.tenantId ?? null,
        tenantName: e.tenantName ?? null,
        detail: e.detail ?? null,
      },
    });
  } catch (err) {
    logWarn(`[platformAudit] audit write failed: ${err instanceof Error ? err.message : err}`);
  }
};

/** Newest-first audit entries for the console (ORDER BY createdAt DESC, id DESC).
 *  The wire `tenantId` is the tenant's PUBLIC id (string|null) — the Int column
 *  stays internal; resolve it here via a lookup against the Tenant table. */
export const listAudit = async (limit: number) => {
  const rows = await prisma.platformAuditLog.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  const tenantModel = requireTenantModel();
  const tenants = tenantModel
    ? await (tenantModel as any).findMany({
        where: { id: { in: rows.map((r) => r.tenantId).filter((v): v is number => v !== null) } },
        select: { id: true, publicId: true },
      })
    : [];
  const publicIdByTenant = new Map(tenants.map((t: { id: number; publicId: string }) => [t.id, t.publicId]));
  return rows.map((r) => ({ ...r, tenantId: r.tenantId === null ? null : publicIdByTenant.get(r.tenantId) ?? null }));
};

export interface CreateTenantInput {
  name: string;
  slug: string;
  timezone?: string;
  adminUsername: string;
  adminPassword: string;
  adminEmail?: string | null;
  /** Optional access window in days from now. */
  accessDays?: number;
}

export const createTenant = async (input: CreateTenantInput) => {
  const { name, slug, timezone = 'Europe/Rome', adminUsername, adminPassword, adminEmail = null, accessDays } = input;

  // Validate BEFORE touching the DB so slug violations fail without a query.
  if (!SLUG_PATTERN.test(slug) || slug.length < 2 || slug.length > 40) {
    throw new PlatformError(400, 'Invalid slug: lowercase letters, digits and hyphens only, 2-40 characters');
  }
  if (RESERVED_SLUGS.includes(slug)) {
    throw new PlatformError(400, `Slug '${slug}' is reserved`);
  }
  if (adminPassword.length < 12) {
    throw new PlatformError(400, 'Admin password must be at least 12 characters');
  }
  const accessUntil = accessDays ? new Date(Date.now() + accessDays * 86_400_000) : null;

  const model = requireTenantModel();
  const existing = await (model as any).findUnique({ where: { slug } });
  if (existing) {
    throw new PlatformError(409, `Tenant with slug '${slug}' already exists (id ${existing.id})`);
  }

  const tenant = await (model as any).create({
    data: { slug, name, timezone, status: 'ACTIVE', accessUntil },
  });

  try {
    await runAsTenant(tenant.id, async () => {
      // Copy tenant 1's settings row as defaults, overriding ids (tenantId too —
      // the tenant extension stamps the new tenant's id; an explicit value hits
      // settings_tenantId_key).
      const defaults = await prisma.settings.findFirst({ where: { id: 1 } });
      const { id: _omit, tenantId: _omitTenant, ...settingsData } = defaults ?? {};
      void _omit; void _omitTenant;
      // tenantId explicitly (copied row's value stripped): the prisma tenant
      // extension does not stamp Settings, and an unchecked create without it
      // fails with 'Argument tenant is missing'.
      await prisma.settings.create({ data: { ...settingsData, tenantId: tenant.id } as any });

      const hashed = await hashPassword(adminPassword);
      await prisma.user.create({
        data: { tenantId: tenant.id, name: `Admin ${name}`, username: adminUsername, password: hashed, role: 'Admin', email: adminEmail },
      });
    });
  } catch (err) {
    // Compensating delete: settings/admin creation is not transactional with
    // the Tenant row — never leave a half-onboarded slug behind.
    await (model as any).delete({ where: { id: tenant.id } }).catch(() => undefined);
    clearTenantCache();
    throw err;
  }

  clearTenantCache();
  await recordAudit({
    action: 'TENANT_CREATED',
    tenantId: tenant.id,
    tenantName: tenant.name,
    detail: `slug=${slug}; admin=${adminUsername}`,
  });
  return tenant;
};

export const updateTenant = async (
  publicId: string,
  data: { status?: 'ACTIVE' | 'DISABLED' | 'ARCHIVED'; accessUntil?: string | null }
) => {
  const model = requireTenantModel();
  const update: Record<string, unknown> = {};
  if (data.status !== undefined) {
    update['status'] = data.status;
    // Reactivation clears the archive anchor (a fresh ARCHIVED cycle needs a
    // fresh archivedAt from the archive route; a plain status flip must not
    // leave a stale anchor behind).
    if (data.status === 'ACTIVE') update['archivedAt'] = null;
  }
  if (data.accessUntil !== undefined) {
    update['accessUntil'] = data.accessUntil === null ? null : new Date(data.accessUntil);
  }
  // :id is a publicId — resolve the row first, mutate by Int id as today.
  const existing = await (model as any).findUnique({ where: { publicId } });
  if (!existing) {
    throw new PlatformError(404, 'Tenant not found');
  }
  // A PATCH setting a field to its CURRENT value must not audit an action
  // that didn't happen — snapshot the old values first.
  const before = await (model as any).findUnique({ where: { id: existing.id }, select: { status: true, accessUntil: true } });
  const tenant = await (model as any).update({ where: { id: existing.id }, data: update });
  clearTenantCache();
  // One audit row per completed mutation: a PATCH carrying both status and
  // accessUntil writes two rows (tenantName is the snapshot from the updated row).
  if (data.status !== undefined && before?.status !== data.status) {
    // ARCHIVED→ACTIVE is the sanctioned reactivation path (the archive route
    // itself is the only way INTO archived — PATCH refuses it upstream).
    const action =
      data.status === 'DISABLED' ? 'TENANT_SUSPENDED'
      : before?.status === 'ARCHIVED' ? 'TENANT_REACTIVATED'
      : 'TENANT_REENABLED';
    await recordAudit({
      action,
      tenantId: tenant.id,
      tenantName: tenant.name,
    });
  }
  if (data.accessUntil !== undefined) {
    // before.accessUntil comes back as Date|null, data.accessUntil is an ISO
    // string|null — compare normalized instants.
    const oldAccess = before?.accessUntil instanceof Date ? before.accessUntil.toISOString() : null;
    const newAccess = data.accessUntil === null ? null : new Date(data.accessUntil).toISOString();
    if (oldAccess !== newAccess) {
      await recordAudit({
        action: data.accessUntil === null ? 'ACCESS_REMOVED' : 'ACCESS_SET',
        tenantId: tenant.id,
        tenantName: tenant.name,
        detail: newAccess,
      });
    }
  }
  return tenant;
};

/**
 * Platform-admin password reset for a tenant Admin: rehash, set
 * tokensRevokedAt (tokenBlacklistService pattern — isTokenRevoked rejects any
 * token issued before this timestamp), so all their sessions die.
 */
export const resetTenantAdminPassword = async (tenantPublicId: string, userPublicId: string, newPassword: string) => {
  if (newPassword.length < 12) {
    throw new PlatformError(400, 'Password must be at least 12 characters');
  }
  // :id / :userId are publicIds — resolve both on the raw client (platform lane).
  const tenantModel = requireTenantModel();
  const tenantRow = await (tenantModel as any).findUnique({ where: { publicId: tenantPublicId } });
  if (!tenantRow) {
    throw new PlatformError(404, 'Tenant not found');
  }
  const tenantId = tenantRow.id as number;
  const user = await prisma.user.findFirst({
    where: { publicId: userPublicId, tenantId, role: 'Admin' },
    select: { id: true, username: true },
  });
  if (!user) {
    throw new PlatformError(404, 'Admin user not found for this tenant');
  }
  const tenant = await (tenantModel as any).findUnique({ where: { id: tenantId }, select: { name: true } });
  await runAsTenant(tenantId, async () => {
    await prisma.user.update({
      where: { id: user.id },
      data: { password: await hashPassword(newPassword), tokensRevokedAt: new Date() },
    });
  });
  clearTenantCache();
  // detail is the username only — never the password.
  await recordAudit({ action: 'ADMIN_PASSWORD_RESET', tenantId, tenantName: tenant?.name ?? null, detail: `username=${user.username}` });
};

/**
 * Export-first offboarding: run the tenant export, and ONLY if it succeeded
 * set status ARCHIVED + archivedAt. Export-first is enforced server-side —
 * the generic PATCH cannot bypass it (409 upstream). Returns the archived
 * row plus the export document (the pre-erasure record / data-portability
 * copy the operator stores).
 */
export const archiveTenant = async (publicId: string) => {
  const model = requireTenantModel();
  const existing = await (model as any).findUnique({ where: { publicId } });
  if (!existing) {
    throw new PlatformError(404, 'Tenant not found');
  }
  if (existing.status === 'ARCHIVED') {
    throw new PlatformError(409, 'Tenant is already archived');
  }

  // (a) export-first: a failed export (throw, or every model skipped) leaves
  // the tenant untouched with a 502.
  let doc: TenantExportResult;
  try {
    doc = await buildTenantExport(existing.id);
    if (doc.skipped.length >= TENANT_EXPORT_MODELS.length) {
      throw new Error('every model was skipped');
    }
  } catch (err) {
    logWarn(`[archive] export failed for tenant ${existing.id}: ${err instanceof Error ? err.message : err}`);
    throw new PlatformError(502, 'Tenant export failed — tenant not archived');
  }

  // (b) compensating semantics: archive + anchor in one row update.
  const tenant = await (model as any).update({
    where: { id: existing.id },
    data: { status: 'ARCHIVED', archivedAt: new Date() },
  });
  clearTenantCache();

  // (c) audit.
  await recordAudit({ action: 'TENANT_ARCHIVED', tenantId: tenant.id, tenantName: tenant.name, detail: `slug=${tenant.slug}` });
  return { tenant, export: doc };
};

export interface TenantExportResult {
  data: Record<string, unknown>;
  skipped: string[];
  filename: string;
}

/** Newest-first erasure tombstones for the console (pseudonymous rows only). */
export const listErasureLog = async (limit: number) => {
  try {
    return await prisma.erasureLog.findMany({
      orderBy: [{ erasedAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
  } catch {
    // Pre-migration DBs have no erasure_logs table — the console still loads.
    return [];
  }
};
