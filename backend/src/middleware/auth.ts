import { Request, Response, NextFunction } from 'express';
import { jwtVerify } from 'jose';
import { isTokenRevoked } from '../services/tokenBlacklistService';
import { validateJwtSecret } from '../utils/jwtSecretValidation';
import { logAuthEvent, logSecurityAlert, logWarn } from '../utils/logger';
import { isPublicId } from '../services/userLookup';
import { db } from '../db';
import { getTenantContext } from '../services/tenantContext';
import '../types';

// Validate JWT_SECRET at module load time - fail fast if invalid
validateJwtSecret();

const JWT_SECRET = process.env.JWT_SECRET!;
// Hoisted: encoding the secret per request allocated a fresh Uint8Array on
// every authed call (CPU prof: per-request middleware allocations)
const JWT_SECRET_BYTES = new TextEncoder().encode(JWT_SECRET);

export interface TokenPayload {
  /** PUBLIC user id (UUID string) — the Int PK never leaves the backend. */
  id: string;
  username: string;
  role: string;
  /** PUBLIC tenant id (UUID string), when the tenant middleware resolved one. */
  tenantId?: string;
}

// ---------------------------------------------------------------------
// Device registry (metadata, not a trust gate). The X-Device-Id header is
// a client-generated UUID: the ONLY auth decision made here is the BANNED
// metadata check — hard revocation of a stolen session stays tokensRevokedAt.
// Rate limiters stay per-IP: NEVER key a limiter on device id (an attacker
// rotates free buckets per fake id; NAT'd venues share one budget).
// ponytail: throttle is an in-memory Map — per-replica only, fine at one
// replica; worst case with >1 replicas is an extra throttled write per hit.
// ---------------------------------------------------------------------
const DEVICE_WRITE_THROTTLE_MS = 60_000;
const deviceWriteAt = new Map<string, number>();

/** Test hook: clear the throttle map between tests. */
export const resetDeviceRegistryState = (): void => { deviceWriteAt.clear(); };

const handleDeviceRegistry = async (req: Request): Promise<void> => {
  const headerDeviceId = req.headers['x-device-id'];
  // Non-conforming values are IGNORED, never 4xx: old FE builds (no header)
  // and malformed headers must keep working unchanged.
  if (typeof headerDeviceId !== 'string' || !isPublicId(headerDeviceId)) return;

  const tenantId = getTenantContext();
  const device = await db.device.findFirst({ where: { clientDeviceId: headerDeviceId } });

  if (device?.status === 'BANNED') {
    const err = new Error('deviceRevoked') as Error & { deviceRevoked?: boolean };
    err.deviceRevoked = true;
    throw err;
  }

  const now = Date.now();
  const throttleKey = `${tenantId}:${headerDeviceId}`;
  const lastWrite = deviceWriteAt.get(throttleKey);
  if (device && lastWrite !== undefined && now - lastWrite < DEVICE_WRITE_THROTTLE_MS) return;

  deviceWriteAt.set(throttleKey, now);
  if (deviceWriteAt.size > 10_000) deviceWriteAt.clear(); // ponytail: crude bound, devices/tenant are tens

  const seen = { lastSeenAt: new Date(), lastUserId: req.user!.id, lastIp: req.ip, userAgent: req.headers['user-agent'] };
  if (!device) {
    await db.device.create({
      data: {
        tenantId,
        clientDeviceId: headerDeviceId,
        name: `Device ${headerDeviceId.slice(0, 8)}`,
        status: 'ACTIVE',
        ...seen,
      },
    });
  } else {
    await db.device.update({ where: { id: device.id }, data: seen });
  }
};

export const authenticateToken = async (req: Request, res: Response, next: NextFunction) => {
  const t = req.t?.bind(req) || ((key: string) => key);
  try {
    // Extract token from Authorization header (Bearer token format)
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      // Log authentication failure - missing token
      logAuthEvent('FAILED_LOGIN', undefined, undefined, false, {
        correlationId: (req as any).correlationId,
        reason: 'Missing or invalid Authorization header',
        path: req.path,
        method: req.method
      });
      return res.status(401).json({ error: t('errors:auth.noTokenProvided') });
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix

    if (!token) {
      // Log authentication failure - empty token
      logAuthEvent('FAILED_LOGIN', undefined, undefined, false, {
        correlationId: (req as any).correlationId,
        reason: 'Empty token',
        path: req.path,
        method: req.method
      });
      return res.status(401).json({ error: t('errors:auth.noTokenProvided') });
    }

    const { payload } = await jwtVerify(token, JWT_SECRET_BYTES);

    // Fail closed on legacy/foreign claim shapes: ids are publicId UUID
    // STRINGS since the uuid-public-ids deploy. Numeric-id tokens (pre-deploy
    // sessions) must re-login — no legacy-token support.
    if (typeof payload.id !== 'string') {
      logSecurityAlert(
        'TOKEN_TENANT_MISMATCH',
        'Token with non-string (legacy numeric) user id rejected',
        { correlationId: (req as any).correlationId, path: req.path, method: req.method },
        'high'
      );
      return res.status(401).json({ error: t('errors:auth.invalidOrExpiredToken') });
    }
    if (payload.tenantId !== undefined && typeof payload.tenantId !== 'string') {
      logSecurityAlert(
        'TOKEN_TENANT_MISMATCH',
        'Token with non-string (legacy numeric) tenantId rejected',
        { correlationId: (req as any).correlationId, path: req.path, method: req.method },
        'high'
      );
      return res.status(401).json({ error: t('errors:auth.invalidOrExpiredToken') });
    }
    const tokenUserPublicId = payload.id;
    const tokenTenantPublicId = payload.tenantId as string | undefined;

    // Extract issued-at time from payload
    const tokenIssuedAt = payload.iat ? new Date(payload.iat * 1000) : undefined;

    // Check if the token has been revoked (also resolves the user row so the
    // Int id stays available internally to handlers)
    const { revoked, user } = await isTokenRevoked(token, tokenUserPublicId, tokenIssuedAt, tokenTenantPublicId);
    if (revoked) {
      // Log authentication failure - revoked token
      logSecurityAlert(
        'REVOKED_TOKEN',
        'Attempted access with revoked token',
        {
          correlationId: (req as any).correlationId,
          userId: tokenUserPublicId,
          username: payload.username,
          path: req.path,
          method: req.method
        },
        'high'
      );
      return res.status(401).json({ error: t('errors:auth.tokenRevoked') });
    }

    // ------------------------------------------------------------------
    // Tenant claim enforcement
    // - Token WITH tenantId: must match the request's RESOLVED tenant
    //   publicId (req.tenant set by tenant middleware) — mismatch = 401.
    // - Token WITHOUT tenantId (legacy):
    //   * cloud mode: fail closed — 401 (legacy tokens must re-login).
    //   * single-tenant mode: accepted for backward compat (the deploy has
    //     exactly one tenant, typically id 1); it's still checked against
    //     req.tenant if the tenant middleware resolved one.
    // ------------------------------------------------------------------
    if (tokenTenantPublicId === undefined) {
      if (process.env.CLOUD_MODE === '1') {
        logSecurityAlert(
          'TOKEN_TENANT_MISMATCH',
          'Legacy token without tenantId rejected in cloud mode',
          { correlationId: (req as any).correlationId, userId: tokenUserPublicId, username: payload.username },
          'high'
        );
        return res.status(401).json({ error: t('errors:auth.invalidOrExpiredToken') });
      }
    } else if (req.tenant !== undefined && tokenTenantPublicId !== req.tenant.publicId) {
      logSecurityAlert(
        'TOKEN_TENANT_MISMATCH',
        'Token tenant does not match request tenant',
        {
          correlationId: (req as any).correlationId,
          userId: tokenUserPublicId,
          username: payload.username,
          path: req.path,
          method: req.method
        },
        'high'
      );
      return res.status(401).json({ error: t('errors:auth.invalidOrExpiredToken') });
    }

    // Attach decoded user info to req.user. id is the Int PK (internal use);
    // publicId is what handlers may echo back to clients.
    req.user = {
      id: user!.id,
      publicId: user!.publicId,
      username: payload.username as string,
      role: payload.role as string
    };

    // Device registry: runs AFTER successful token validation. A banned
    // device's NEXT request is rejected; an active session/token itself is
    // unaffected (banning does NOT revoke live tokens — combine with a user
    // password reset / tokensRevokedAt for a hard kill).
    try {
      await handleDeviceRegistry(req);
    } catch (error) {
      if ((error as { deviceRevoked?: boolean }).deviceRevoked) {
        return res.status(401).json({ error: t('errors:auth.deviceRevoked') });
      }
      // Registration is metadata, never a trust gate: log and continue.
      logWarn('Device registry update failed (request continues)', {
        correlationId: (req as any).correlationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    next();
  } catch (error) {
    // Log authentication failure - invalid or expired token
    logAuthEvent('FAILED_LOGIN', undefined, undefined, false, {
      correlationId: (req as any).correlationId,
      reason: 'Invalid or expired token',
      path: req.path,
      method: req.method,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    // Return 401 for authentication failures
    return res.status(401).json({ error: t('errors:auth.invalidOrExpiredToken') });
  }
};
