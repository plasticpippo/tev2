import { Request, Response, NextFunction } from 'express';
import { jwtVerify } from 'jose';
import { isTokenRevoked } from '../services/tokenBlacklistService';
import { validateJwtSecret } from '../utils/jwtSecretValidation';
import { logAuthEvent, logSecurityAlert } from '../utils/logger';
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
      return res.status(401).json({ error: t('errors.auth.noTokenProvided') });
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
      return res.status(401).json({ error: t('errors.auth.noTokenProvided') });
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
      return res.status(401).json({ error: t('errors.auth.invalidOrExpiredToken') });
    }
    if (payload.tenantId !== undefined && typeof payload.tenantId !== 'string') {
      logSecurityAlert(
        'TOKEN_TENANT_MISMATCH',
        'Token with non-string (legacy numeric) tenantId rejected',
        { correlationId: (req as any).correlationId, path: req.path, method: req.method },
        'high'
      );
      return res.status(401).json({ error: t('errors.auth.invalidOrExpiredToken') });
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
      return res.status(401).json({ error: t('errors.auth.tokenRevoked') });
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
        return res.status(401).json({ error: t('errors.auth.invalidOrExpiredToken') });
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
      return res.status(401).json({ error: t('errors.auth.invalidOrExpiredToken') });
    }

    // Attach decoded user info to req.user. id is the Int PK (internal use);
    // publicId is what handlers may echo back to clients.
    req.user = {
      id: user!.id,
      publicId: user!.publicId,
      username: payload.username as string,
      role: payload.role as string
    };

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
    return res.status(401).json({ error: t('errors.auth.invalidOrExpiredToken') });
  }
};
