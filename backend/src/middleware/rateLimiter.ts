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
