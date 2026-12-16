import { Request, Response } from 'express';
import { prisma } from '../prisma';
import { mapLegacyStaffLoginMode } from './users';
import { logError } from '../utils/logger';
import '../types';

// Public tenant info — resolved by tenant middleware (bypasses auth, and is in
// its bypass list so unresolvable hosts still get a clean JSON response here).
export const tenantInfoHandler = async (req: Request, res: Response) => {
  // Cloud mode: the middleware resolved req.tenant. Single-tenant mode: it
  // only sets req.tenantId (no Tenant row lookup) — fall back to the implied
  // tenant, otherwise the login screen never learns the staff login mode.
  const tenantId = req.tenant?.id ?? req.tenantId;
  if (tenantId === undefined) {
    return res.status(404).json({ error: 'Unknown tenant' });
  }
  // staffLoginMode pre-auth: the login screen needs it before any token
  // exists. Raw prisma lookup keyed by tenantId — this route can run outside
  // the scoped-client paths, so don't rely on req-scoping here.
  let staffLoginMode: string = 'PASSWORD';
  try {
    const settings = await prisma.settings.findUnique({
      where: { tenantId },
      select: { staffLoginMode: true },
    });
    if (settings?.staffLoginMode) staffLoginMode = mapLegacyStaffLoginMode(settings.staffLoginMode);
  } catch (e) {
    // Mode is cosmetic for the login screen; default rather than 500.
    logError(e instanceof Error ? e : 'tenant-info settings lookup failed', {
      correlationId: (req as any).correlationId,
    });
  }
  // Pre-auth response is minimal by design (owner decision 2026-11-26: no
  // tenant-identifying data pre-auth) — only what the login screen and
  // BackupSettings strictly need. `name` is deliberately omitted.
  res.json({ slug: req.tenant?.slug, staffLoginMode, cloudMode: process.env.CLOUD_MODE === '1' });
};
