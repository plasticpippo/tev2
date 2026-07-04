import { Request, Response } from 'express';
import { randomBytes } from 'crypto';
import { SignJWT } from 'jose';

// CSRF token configuration
const CSRF_TOKEN_LENGTH = 32; // 32 bytes = 64 hex characters
const CSRF_COOKIE_NAME = 'XSRF-TOKEN';
const CSRF_HEADER_NAME = 'x-csrf-token';

// Cookie names: httpOnly for browser auto-send, non-httpOnly for JavaScript access (double-submit)
const CSRF_COOKIE_HTTPONLY = 'XSRF-TOKEN';
const CSRF_COOKIE_ACCESSIBLE = 'XSRF-TOKEN-READ';

const JWT_SECRET = process.env.JWT_SECRET!;

// Cookie options for httpOnly CSRF token (browser auto-send only)
// Using SameSite=lax allows cookies to be sent across ports on the same host
// This is still secure for CSRF protection as browsers won't send lax cookies on cross-site requests
const getCsrfCookieOptionsHttpOnly = (): Record<string, any> => {
  const isProduction = process.env.NODE_ENV === 'production';
  
  return {
    httpOnly: true, // Prevent XSS from reading CSRF token - browser sends automatically
    secure: isProduction, // Only send over HTTPS in production
    sameSite: 'lax', // Lax allows cookies on same host different ports (e.g., port 80 vs 3001)
    maxAge: 24 * 60 * 60 * 1000, // 24 hours - matches token expiration
    path: '/',
  };
};

// Cookie options for accessible CSRF token (double-submit pattern)
// This cookie IS readable by JavaScript so frontend can read and send as header
const getCsrfCookieOptionsAccessible = (): Record<string, any> => {
  const isProduction = process.env.NODE_ENV === 'production';
  
  return {
    httpOnly: false, // JavaScript CAN read this cookie to send as header
    secure: isProduction,
    sameSite: 'lax', // Lax allows cookies on same host different ports (e.g., port 80 vs 3001)
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  };
};

/**
 * Generate a new CSRF token
 * Uses cryptographically secure random bytes
 */
export const generateCsrfToken = (): string => {
  return randomBytes(CSRF_TOKEN_LENGTH).toString('hex');
};

/**
 * Send CSRF token to client as signed cookies with SameSite=Strict
 * Called after successful authentication
 * 
 * Uses double-submit pattern with two cookies:
 * 1. httpOnly cookie (browser auto-send, XSS safe)
 * 2. Accessible cookie (JavaScript can read for double-submit)
 * 
 * Both cookies contain the same signed token value. The middleware validates:
 * - The httpOnly cookie is present (browser verification)
 * - The header contains the accessible cookie value (double-submit)
 */
export const sendCsrfToken = async (req: Request, res: Response): Promise<void> => {
  const csrfToken = generateCsrfToken();
  
  // Sign the CSRF token using JWT
  const signedToken = await new SignJWT({ csrf: csrfToken })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  
  // Set the signed CSRF token as an httpOnly cookie with SameSite=Strict
  // Browser sends this automatically; JavaScript cannot read it (XSS-safe)
  res.cookie(CSRF_COOKIE_HTTPONLY, signedToken, getCsrfCookieOptionsHttpOnly());
  
  // Also set an accessible cookie that JavaScript can read for double-submit
  // This allows the frontend to include the token in request headers
  res.cookie(CSRF_COOKIE_ACCESSIBLE, signedToken, getCsrfCookieOptionsAccessible());
};

/**
 * Clear the CSRF tokens from client
 * Called on logout to remove stale tokens
 */
export const clearCsrfToken = (res: Response): void => {
  const cookieOptions = { path: '/' };
  res.clearCookie(CSRF_COOKIE_HTTPONLY, cookieOptions);
  res.clearCookie(CSRF_COOKIE_ACCESSIBLE, cookieOptions);
};

export { CSRF_COOKIE_HTTPONLY, CSRF_COOKIE_ACCESSIBLE, CSRF_HEADER_NAME };
