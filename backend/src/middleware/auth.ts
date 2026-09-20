import { Request, Response, NextFunction } from 'express';
import { jwtVerify } from 'jose';
import { isTokenRevoked } from '../services/tokenBlacklistService';
import { validateJwtSecret } from '../utils/jwtSecretValidation';
import { logAuthEvent, logSecurityAlert } from '../utils/logger';
import '../types';

// Validate JWT_SECRET at module load time - fail fast if invalid
validateJwtSecret();

const JWT_SECRET = process.env.JWT_SECRET!;

export interface TokenPayload {
  id: number;
  username: string;
  role: string;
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

    // Verify the token using jose library
    const secret = new TextEncoder().encode(JWT_SECRET);
    const { payload } = await jwtVerify(token, secret);

    // Extract issued-at time from payload
    const tokenIssuedAt = payload.iat ? new Date(payload.iat * 1000) : undefined;

    // Check if the token has been revoked
    const revoked = await isTokenRevoked(token, payload.id as number, tokenIssuedAt, payload.tenantId !== undefined ? Number(payload.tenantId) : undefined);
    if (revoked) {
      // Log authentication failure - revoked token
      logSecurityAlert(
        'REVOKED_TOKEN',
        'Attempted access with revoked token',
        {
          correlationId: (req as any).correlationId,
          userId: payload.id,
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
    // - Token WITH tenantId: must match the request's resolved tenant
    //   (req.tenantId set by tenant middleware) — mismatch = 401.
    // - Token WITHOUT tenantId (legacy):
    //   * cloud mode: fail closed — 401 (legacy tokens must re-login).
    //   * single-tenant mode: accepted for backward compat (the deploy has
    //     exactly one tenant, typically id 1); it's still checked against
    //     req.tenantId if the tenant middleware resolved one.
    // ------------------------------------------------------------------
    const tokenTenantId = payload.tenantId !== undefined ? Number(payload.tenantId) : undefined;
    if (tokenTenantId === undefined) {
      if (process.env.CLOUD_MODE === '1') {
        logSecurityAlert(
          'TOKEN_TENANT_MISMATCH',
          'Legacy token without tenantId rejected in cloud mode',
          { correlationId: (req as any).correlationId, userId: payload.id, username: payload.username },
          'high'
        );
        return res.status(401).json({ error: t('errors.auth.invalidOrExpiredToken') });
      }
    } else if (req.tenantId !== undefined && tokenTenantId !== req.tenantId) {
      logSecurityAlert(
        'TOKEN_TENANT_MISMATCH',
        'Token tenant does not match request tenant',
        {
          correlationId: (req as any).correlationId,
          userId: payload.id,
          username: payload.username,
          path: req.path,
          method: req.method
        },
        'high'
      );
      return res.status(401).json({ error: t('errors.auth.invalidOrExpiredToken') });
    }

    // Attach decoded user info to req.user
    req.user = {
      id: payload.id as number,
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
