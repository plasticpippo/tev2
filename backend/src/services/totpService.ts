/**
 * TOTP (Google Authenticator) helpers — thin wrapper over otplib.
 * Secrets are stored base32 (the native authenticator format).
 */
import { authenticator } from 'otplib';

// Accept codes from the previous/next 30s step (phone clock drift); a wider
// window weakens 2FA, a narrower one generates support tickets.
authenticator.options = { window: 1 };

export const generateTotpSecret = (): string => authenticator.generateSecret();

export const totpKeyUri = (accountLabel: string, issuer: string, secret: string): string =>
  authenticator.keyuri(accountLabel, issuer, secret);

export const verifyTotp = (token: string, secret: string): boolean => {
  try {
    return authenticator.verify({ token: token.replace(/\s+/g, ''), secret });
  } catch {
    return false;
  }
};
