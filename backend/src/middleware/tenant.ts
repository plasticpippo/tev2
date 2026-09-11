import type { Request } from 'express';

/**
 * Read the tenant id attached by the tenant-resolution middleware.
 * Throws (500) if absent: calling this without tenant context is a server
 * wiring bug, not a client error.
 */
export const getTenantId = (req: Request): number => {
  const t = (req as any).tenantId;
  if (!t) {
    throw Object.assign(new Error('tenant context missing'), { status: 500 });
  }
  return t;
};
