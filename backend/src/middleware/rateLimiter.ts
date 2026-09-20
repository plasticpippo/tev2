import { rateLimit } from 'express-rate-limit';
import { Request, Response } from 'express';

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
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => req.ip || 'unknown',
  handler: authLimitHandler,
});

export const staffAuthRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => `${req.ip || 'unknown'}:${(req.body as any)?.username || ''}`,
  handler: authLimitHandler,
});

// Limiter for POST /login/totp: shared by owner and staff flows and its body
// has no username — key per IP at 20/15 min.
export const totpRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => req.ip || 'unknown',
  handler: authLimitHandler,
});

// Router middleware for POST /login: the limiter choice needs the parsed body
// (email identifier vs username), so dispatch here instead of mounting one
// static limiter on the route.
export const loginRateLimiter = (req: Request, res: Response, next: any) => {
  const isEmail = String((req.body as any)?.username || '').includes('@');
  return (isEmail ? ownerAuthRateLimiter : staffAuthRateLimiter)(req, res, next);
};
