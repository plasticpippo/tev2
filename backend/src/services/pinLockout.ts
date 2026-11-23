// Per-account PIN brute-force lockout, complementing the loose per-IP staff
// limiter (NAT'd venues share one IP). 5 failures within 15 min → locked 5 min.
// ponytail: in-memory, per API instance (cleared on restart); Redis if the API ever runs >1 replica

const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCK_DURATION_MS = 5 * 60 * 1000;

const attempts = new Map<string, { failures: number; firstFailureAt: number; lockedUntil: number }>();

const key = (userId: number, tenantId: number) => `${tenantId}:${userId}`;

export const isPinLocked = (userId: number, tenantId: number): boolean => {
  const entry = attempts.get(key(userId, tenantId));
  return !!entry && entry.lockedUntil > Date.now();
};

export const recordPinFailure = (userId: number, tenantId: number): void => {
  const k = key(userId, tenantId);
  const ts = Date.now();
  const entry = attempts.get(k);
  if (!entry || ts - entry.firstFailureAt >= FAILURE_WINDOW_MS) {
    attempts.set(k, { failures: 1, firstFailureAt: ts, lockedUntil: 0 });
    return;
  }
  entry.failures += 1;
  if (entry.failures >= MAX_FAILURES) entry.lockedUntil = ts + LOCK_DURATION_MS;
};

export const resetPinFailures = (userId: number, tenantId: number): void => {
  attempts.delete(key(userId, tenantId));
};
