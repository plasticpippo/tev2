import { rateLimit } from 'express-rate-limit';
import { Request, Response } from 'express';

// Login rate-limit thresholds are env-tunable (owner decision 2026-11-26).
// STAFF_LOGIN_USER_MAX (default 5), STAFF_LOGIN_IP_MAX (30),
// OWNER_LOGIN_IP_MAX (10), TOTP_LOGIN_IP_MAX (20), LOGIN_WINDOW_MINUTES (15).
const envInt = (name: string, fallback: number): number => {
  const v = parseInt(process.env[name] || '', 10);
  return Number.isNaN(v) || v <= 0 ? fallback : v;
};

const LOGIN_WINDOW_MS = envInt('LOGIN_WINDOW_MINUTES', 15) * 60 * 1000;

export const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req: Request, res: Response) => {
    const t = req.t?.bind(req) || ((key: string) => key);
    res.status(429).json({ error: t('errors:rateLimiter.writeLimitExceeded') });
  },
});

export const customerRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req: Request, res: Response) => {
    const t = req.t?.bind(req) || ((key: string) => key);
    res.status(429).json({ error: t('errors:rateLimiter.rateLimitExceeded') });
  },
});

// Brute-force protection for the login endpoint - deliberately tighter than
// the general limiter (login is the only unauthenticated auth endpoint).
// Key includes the username so one target's lockout doesn't rate-limit
// unrelated logins from the same IP (and vice versa behind NAT).
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => `${req.ip || 'unknown'}:${(req.body as any)?.username || ''}`,
  handler: (req: Request, res: Response) => {
    const t = req.t?.bind(req) || ((key: string) => key);
    res.status(429).json({ error: t('errors:rateLimiter.tooManyAuthAttempts') });
  },
});

// Shared 429 handler for all auth limiters.
const authLimitHandler = (req: Request, res: Response) => {
  const t = req.t?.bind(req) || ((key: string) => key);
  res.status(429).json({ error: t('errors:rateLimiter.tooManyAuthAttempts') });
};

// Split limiters: company (email) login is the high-value target — attackers
// rotate emails, so key per IP only and keep it strict. Staff (username)
// login keys ip+username like the old shared limiter, looser because a NAT'd
// venue has many staff logging in from one IP.
export const ownerAuthRateLimiter = rateLimit({
  windowMs: LOGIN_WINDOW_MS,
  max: envInt('OWNER_LOGIN_IP_MAX', 10),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => req.ip || 'unknown',
  handler: authLimitHandler,
});

// Per-username bucket: 5 attempts / window per ip+username.
export const staffAuthRateLimiter = rateLimit({
  windowMs: LOGIN_WINDOW_MS,
  max: envInt('STAFF_LOGIN_USER_MAX', 5),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => `${req.ip || 'unknown'}:${(req.body as any)?.username || ''}`,
  handler: authLimitHandler,
});

// Overall per-IP cap on staff logins: blocks username-spraying, where each
// distinct username would otherwise get its own fresh bucket above.
export const staffIpAuthRateLimiter = rateLimit({
  windowMs: LOGIN_WINDOW_MS,
  max: envInt('STAFF_LOGIN_IP_MAX', 30),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => req.ip || 'unknown',
  handler: authLimitHandler,
});

// Limiter for POST /login/totp: shared by owner and staff flows and its body
// has no username — key per IP.
export const totpRateLimiter = rateLimit({
  windowMs: LOGIN_WINDOW_MS,
  max: envInt('TOTP_LOGIN_IP_MAX', 20),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => req.ip || 'unknown',
  handler: authLimitHandler,
});

// Router middleware for POST /login and /unlock: the per-IP staff cap runs
// first (blocks username-spraying), then the limiter choice needs the parsed
// body (email identifier vs username), so dispatch here. Chaining is fine:
// the owner limiter (10/IP) is stricter than the 30/IP staff cap, so owner
// logins are unaffected by the extra per-IP counter.
export const loginRateLimiter = (req: Request, res: Response, next: any) => {
  // Per-IP cap first (blocks username-spraying), then dispatch. Chaining is
  // harmless for owner logins: ownerAuth (10/IP) is stricter than 30/IP.
  return staffIpAuthRateLimiter(req, res, () => {
    const isEmail = String((req.body as any)?.username || '').includes('@');
    return (isEmail ? ownerAuthRateLimiter : staffAuthRateLimiter)(req, res, next);
  });
};
