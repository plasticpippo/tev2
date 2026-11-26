/**
 * Public-id helpers: every client-visible user identifier is a UUID
 * (User.publicId); the Int PK stays internal. One choke point for the
 * uuid-shape guard + the publicId -> Int resolution used by handlers that
 * receive a client-supplied userId.
 */
import { db } from '../db';

// Contract shape: 36 chars of hex + dashes (Prisma's uuid() default).
const PUBLIC_ID_RE = /^[0-9a-fA-F-]{36}$/;

export const isPublicId = (v: unknown): v is string =>
  typeof v === 'string' && PUBLIC_ID_RE.test(v);

/**
 * Resolve a client-supplied publicId to the tenant-scoped user's Int id.
 * Returns null for a malformed id or an unknown/not-in-this-tenant user —
 * callers answer 400; a non-string can never reach a where clause.
 */
export const resolveUserIdByPublicId = async (publicId: unknown): Promise<number | null> => {
  if (!isPublicId(publicId)) return null;
  const user = await db.user.findFirst({
    where: { publicId },
    select: { id: true },
  });
  return user?.id ?? null;
};
