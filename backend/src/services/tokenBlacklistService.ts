import { getTenantContext, runAsTenant } from './tenantContext';
import { db } from '../db';
import { createHash } from 'crypto';

/**
 * Hash a token using SHA-256
 * @param token - The token to hash
 * @returns The SHA-256 hash of the token as a hexadecimal string
 */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Revoke a token by storing its hash in the RevokedToken table
 * @param token - The JWT token to revoke
 * @param userId - The ID of the user who owns the token
 * @param expiresAt - The expiration date of the token
 */
export async function revokeToken(token: string, userId: string, expiresAt: Date): Promise<void> {
  const tokenDigest = hashToken(token);
  
  await db.revokedToken.create({
    data: {
      tenantId: getTenantContext() ?? 1,
      tokenDigest,
      userId: parseInt(userId, 10),
      expiresAt,
    },
  });
}

/**
 * Check if a token has been revoked
 * @param token - The JWT token to check
 * @param userId - Optional user ID to check tokensRevokedAt field
 * @param tokenIssuedAt - Optional token issued-at timestamp to compare with tokensRevokedAt
 * @returns True if the token is revoked, false otherwise
 */
export async function isTokenRevoked(
  token: string,
  userId?: number,
  tokenIssuedAt?: Date,
  tokenTenantId?: number
): Promise<boolean> {
  const tokenDigest = hashToken(token);

  // Fail-closed: errors propagate to authenticateToken, which rejects with 401.
  // Swallowing them here (previous `catch { return false }`) let revoked tokens
  // through whenever the blacklist lookup threw (e.g. transient DB outage).
  const revokedToken = await db.revokedToken.findFirst({
    where: {
      tokenDigest,
    },
  });

  if (revokedToken !== null) {
    return true;
  }

  if (userId && tokenIssuedAt) {
    // Cloud mode: users are tenant-scoped. The request's tenant can differ
    // from the token's (cross-tenant header lie, rejected by auth middleware
    // right after this check) — look the row up in the TOKEN's tenant so this
    // check reports revocation truth instead of "user invisible → revoked".
    const lookup = () =>
      db.user.findUnique({ where: { id: userId }, select: { tokensRevokedAt: true } });
    const user = tokenTenantId !== undefined
      ? await runAsTenant(tokenTenantId, lookup)
      : await lookup();

    // A missing user row means the account was deleted: every token signed for
    // it is dead. Bumping tokensRevokedAt in the delete handler cannot cover
    // this — the row (and the timestamp) is gone after db.user.delete.
    if (!user || (user.tokensRevokedAt && tokenIssuedAt < user.tokensRevokedAt)) {
      return true;
    }
  }

  return false;
}

/**
 * Revoke all tokens for a specific user
 * @param userId - The ID of the user whose tokens should be revoked
 */
export async function revokeAllUserTokens(userId: string): Promise<void> {
  await db.user.update({
    where: {
      id: parseInt(userId, 10),
    },
    data: {
      tokensRevokedAt: new Date(),
    },
  });
}

/**
 * Delete all expired tokens from the RevokedToken table
 * @returns The count of deleted records
 */
export async function cleanupExpiredTokens(): Promise<number> {
  const result = await db.revokedToken.deleteMany({
    where: {
      expiresAt: {
        lt: new Date(),
      },
    },
  });
  
  return result.count;
}
