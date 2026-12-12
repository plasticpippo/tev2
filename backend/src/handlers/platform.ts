/**
 * Platform console API — mounted at /api/platform. /login host-gates itself
 * (isAdminHost, cloud mode) and every other route is masked by platformAuth's
 * generic 404, so tenant hosts can't discover the control plane. Auth is a
 * standalone JWT
 * minted here (role PLATFORM_ADMIN, no user/tenant claims) — tenant user
 * tokens are rejected by platformAuth.
 */
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { SignJWT, jwtVerify } from 'jose';
import { validateJwtSecret } from '../utils/jwtSecretValidation';
import { comparePassword, hashPassword } from '../utils/password';
import { ownerAuthRateLimiter } from '../middleware/rateLimiter';
import { notFoundHandler } from '../middleware/errorHandler';
import { isAdminHost, isCloudMode } from '../services/tenantContext';
import { clearTenantCache } from '../middleware/tenant';
import {
  listTenants,
  createTenant,
  updateTenant,
  resetTenantAdminPassword,
  archiveTenant,
  listErasureLog,
  recordAudit,
  listAudit,
} from '../services/platformService';
import { getTenantByPublicId } from '../services/tenantService';
import { buildTenantExport } from '../services/tenantExport';

validateJwtSecret();
const JWT_SECRET = process.env.JWT_SECRET!;
const secretKey = new TextEncoder().encode(JWT_SECRET);

// Timing equalization for the unconfigured-credentials case (mirrors the
// DUMMY_PASSWORD_HASH pattern in users.ts) so 401s don't leak config state.
const DUMMY_HASH: Promise<string> = hashPassword('platform-admin-timing-dummy-value');

/**
 * Bearer auth for the platform console: requires a PLATFORM_ADMIN role token
 * carrying NO user/tenant claims — a tenant JWT (id/username/tenantId) is
 * rejected even if signed with the same secret (defensive against claim
 * confusion between the two auth planes).
 */
export const platformAuth = async (req: Request, res: Response, next: NextFunction) => {
  // Auth failures respond with the app-wide 404 not-found shape (via the real
  // notFoundHandler) so a registered-but-protected route is indistinguishable
  // from an unregistered one — no oracle for route discovery (pentest F-06).
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return notFoundHandler(req, res);
    }
    const { payload } = await jwtVerify(authHeader.substring(7), secretKey);
    if (
      payload.role !== 'PLATFORM_ADMIN' ||
      payload.id !== undefined ||
      payload.username !== undefined ||
      payload.tenantId !== undefined
    ) {
      return notFoundHandler(req, res);
    }
    next();
  } catch {
    return notFoundHandler(req, res);
  }
};

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const PASSWORD_MIN = 12;

const createTenantSchema = z.object({
  name: z.string().min(1).max(200),
  slug: z.string().regex(SLUG_REGEX).min(2).max(40),
  timezone: z.string().min(1).max(64).optional(),
  adminUsername: z.string().min(1).max(100),
  adminPassword: z.string().min(PASSWORD_MIN),
  adminEmail: z.string().email().optional(),
  accessDays: z.number().int().positive().optional(),
});

const updateTenantSchema = z
  .object({
    // ARCHIVED is parseable only so the guard below can answer 409 with the
    // archive-flow instruction (a bare zod rejection would be a 400).
    status: z.enum(['ACTIVE', 'DISABLED', 'ARCHIVED']).optional(),
    accessUntil: z.string().datetime().nullable().optional(),
  })
  .refine((d) => d.status !== undefined || d.accessUntil !== undefined, {
    message: 'Nothing to update: provide status and/or accessUntil',
  });

const resetPasswordSchema = z.object({
  newPassword: z.string().min(PASSWORD_MIN),
});

const parseOr400 = (schema: z.ZodTypeAny, req: Request, res: Response): unknown | undefined => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return undefined;
  }
  return parsed.data;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fail = (res: Response, error: any) => {
  const status = typeof error?.status === 'number' ? error.status : 500;
  res.status(status).json({ error: error?.message || 'Internal error' });
};

export const platformRouter = Router();

// Tenant hosts must not reach the control plane (the tenant middleware no
// longer short-circuits /api/platform): every platform route, registered or
// not, answers with the app-wide not-found shape — no route oracle, and an
// operator token presented from a tenant host is refused too. Cloud mode only:
// single-tenant deployments have no tenant hosts.
platformRouter.use((req: Request, res: Response, next: NextFunction) => {
  if (isCloudMode() && !isAdminHost(req.headers.host)) return notFoundHandler(req, res);
  next();
});

platformRouter.post('/login', ownerAuthRateLimiter, async (req: Request, res: Response) => {
  const body = parseOr400(loginSchema, req, res);
  if (body === undefined) return;
  const { email, password } = body as { email: string; password: string };

  const configuredHash = process.env.PLATFORM_ADMIN_PASSWORD_HASH;
  const configuredEmail = process.env.PLATFORM_ADMIN_EMAIL;
  // Always run exactly one bcrypt compare (timing equalization), then decide.
  const passwordOk = await comparePassword(password, configuredHash ?? (await DUMMY_HASH));
  if (!configuredHash || !configuredEmail || configuredEmail !== email || !passwordOk) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const hours = Number.parseInt(process.env.PLATFORM_TOKEN_HOURS || '12', 10) || 12;
  const token = await new SignJWT({ role: 'PLATFORM_ADMIN' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${hours}h`)
    .sign(secretKey);
  // Success only — failed logins are NEVER audited (an attacker hammering
  // this endpoint must not be able to grow the table).
  void recordAudit({ action: 'OPERATOR_LOGIN', detail: req.ip ?? null });
  return res.json({ token });
});

platformRouter.get('/tenants', platformAuth, async (_req: Request, res: Response) => {
  try {
    res.json({ tenants: await listTenants() });
  } catch (error) {
    fail(res, error);
  }
});

platformRouter.get('/audit', platformAuth, async (req: Request, res: Response) => {
  // limit: optional integer 1..200, default 50 — out-of-range or garbage
  // clamps, never a 400 (contract).
  const raw = Number.parseInt(String(req.query.limit ?? ''), 10);
  const clampedLimit = Number.isInteger(raw) ? Math.min(Math.max(raw, 1), 200) : 50;
  try {
    // ponytail: limit-only, add cursor when the table passes ~10k rows
    res.json({ entries: await listAudit(clampedLimit) });
  } catch (error) {
    fail(res, error);
  }
});

platformRouter.post('/tenants', platformAuth, async (req: Request, res: Response) => {
  const body = parseOr400(createTenantSchema, req, res);
  if (body === undefined) return;
  try {
    const tenant = await createTenant(body as never);
    res.status(201).json(tenant);
  } catch (error) {
    fail(res, error);
  }
});

platformRouter.patch('/tenants/:id', platformAuth, async (req: Request, res: Response) => {
  const body = parseOr400(updateTenantSchema, req, res);
  if (body === undefined) return;
  // The archive route is the only way INTO archived (export-first is
  // mandatory server-side, not a UI convention). PATCHing OUT of archived
  // (→ACTIVE, reactivation) IS allowed and clears archivedAt.
  if ((body as { status?: string }).status === 'ARCHIVED') {
    return res.status(409).json({ error: 'Use POST /api/platform/tenants/:id/archive — export-first archiving is mandatory' });
  }
  // :id is the tenant's publicId UUID; numeric/legacy ids fail closed with 400.
  const id = req.params.id;
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) return res.status(400).json({ error: 'Invalid tenant id' });
  try {
    const tenant = await updateTenant(id, body as { status?: 'ACTIVE' | 'DISABLED' | 'ARCHIVED'; accessUntil?: string | null });
    // Status/accessUntil changes must be live on the next request, not after
    // the host-resolution cache TTL (pentest F-10).
    clearTenantCache();
    res.json(tenant);
  } catch (error) {
    fail(res, error);
  }
});

const PUBLIC_ID_RE = /^[0-9a-fA-F-]{36}$/;

// POST /api/platform/tenants/:id/export — the operator's sanctioned way to run
// a tenant's data-portability export for ANOTHER tenant (the tenant-side
// /api/backup/local/tenant-export reads the caller's own ALS context and
// fails closed on the admin host). Works on ARCHIVED tenants too (the
// pre-erasure copy), as long as the tenant still exists.
platformRouter.post('/tenants/:id/export', platformAuth, async (req: Request, res: Response) => {
  const id = req.params.id;
  if (!PUBLIC_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid tenant id' });
  try {
    const tenant = await getTenantByPublicId(id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    const doc = await buildTenantExport(tenant.id);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename=${doc.filename}`);
    res.json(doc.data);
  } catch (error) {
    fail(res, error);
  }
});

// POST /api/platform/tenants/:id/archive — export-first offboarding: the
// export runs internally and ONLY a successful one archives (failure → 502,
// tenant unchanged). Sets ARCHIVED + archivedAt, audits TENANT_ARCHIVED.
// The export document is returned in the response — the operator stores it
// (it is the pre-erasure record and the tenant's data-portability copy).
platformRouter.post('/tenants/:id/archive', platformAuth, async (req: Request, res: Response) => {
  const id = req.params.id;
  if (!PUBLIC_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid tenant id' });
  try {
    const { tenant, export: doc } = await archiveTenant(id);
    res.json({ tenant, export: doc.data, filename: doc.filename });
  } catch (error) {
    fail(res, error);
  }
});

// GET /api/platform/erasure-log?limit=50 — pseudonymous erasure tombstones
// (GDPR Art. 17 provability). platformAuth-masked like every other route here.
platformRouter.get('/erasure-log', platformAuth, async (req: Request, res: Response) => {
  const raw = Number.parseInt(String(req.query.limit ?? ''), 10);
  const clampedLimit = Number.isInteger(raw) ? Math.min(Math.max(raw, 1), 200) : 50;
  try {
    res.json({ entries: await listErasureLog(clampedLimit) });
  } catch (error) {
    fail(res, error);
  }
});

platformRouter.post(
  '/tenants/:id/admins/:userId/reset-password',
  platformAuth,
  async (req: Request, res: Response) => {
    const body = parseOr400(resetPasswordSchema, req, res);
    if (body === undefined) return;
    // :id and :userId are publicId UUIDs; numeric/legacy ids fail closed.
    const id = req.params.id;
    const userId = req.params.userId;
    if (!/^[0-9a-fA-F-]{36}$/.test(id) || !/^[0-9a-fA-F-]{36}$/.test(userId)) {
      return res.status(400).json({ error: 'Invalid id' });
    }
    try {
      await resetTenantAdminPassword(id, userId, (body as { newPassword: string }).newPassword);
      res.status(204).end();
    } catch (error) {
      fail(res, error);
    }
  }
);
