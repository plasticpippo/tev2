import { getTenantContext, isCloudMode, runAsTenant } from '../services/tenantContext';
import { prisma } from '../prisma';
import express, { Request, Response, NextFunction } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { db } from '../db';
import type { User } from '../types';
import { hashPassword, comparePassword, needsRehash } from '../utils/password';
import { authenticateToken } from '../middleware/auth';
import { isAdminRole, isValidRole } from '../middleware/authorization';
import { requireAdmin } from '../middleware/authorization';
import { authRateLimiter, loginRateLimiter, totpRateLimiter } from '../middleware/rateLimiter';
import { revokeToken, revokeAllUserTokens } from '../services/tokenBlacklistService';
import { sendEmail } from '../services/emailService';
import { recordAudit } from '../services/platformService';
import { z } from 'zod';
import { validateJwtSecret } from '../utils/jwtSecretValidation';
import { logError, logAuthEvent, logDataAccess, logAuditEvent, logSecurityAlert } from '../utils/logger';
import { toUserDTO, toUserDTOArray, toUserReferenceDTO, toUserReferenceDTOArray } from '../types/dto';
import { getTenantById, getTenantByPublicId, isTenantBlocked } from '../services/tenantService';
import { isPublicId, resolveUserIdByPublicId } from '../services/userLookup';
import { generateTotpSecret, totpKeyUri, verifyTotp } from '../services/totpService';
import { isPinLocked, recordPinFailure, resetPinFailures } from '../services/pinLockout';
import { anonymizeUser, isErasedEmail } from '../services/erasureService';
import { createHash, randomBytes } from 'crypto';
import QRCode from 'qrcode';

// Validate JWT_SECRET at module load time - fail fast if invalid
validateJwtSecret();

const JWT_SECRET = process.env.JWT_SECRET!;

export const usersRouter = express.Router();

// Password policy: per-tenant (Settings → passwordPolicy), applied to
// new/changed passwords only. Existing passwords are never re-validated.
type PasswordPolicySettings = {
  passwordMinLength?: number | null;
  passwordRequireDigit?: boolean | null;
  passwordRequireUppercase?: boolean | null;
  passwordRequireSymbol?: boolean | null;
};

export const makePasswordSchema = (s: PasswordPolicySettings | null | undefined) => {
  const min = Math.min(16, Math.max(4, s?.passwordMinLength ?? 12));
  let schema = z.string().min(min, `Password must be at least ${min} characters`);
  if (s?.passwordRequireDigit) schema = schema.regex(/\d/, 'Password must contain at least one digit');
  if (s?.passwordRequireUppercase) schema = schema.regex(/[A-Z]/, 'Password must contain at least one uppercase letter');
  if (s?.passwordRequireSymbol) schema = schema.regex(/[^A-Za-z0-9]/, 'Password must contain at least one symbol');
  return schema;
};

// Shared choke point for every password-setting site (create user, self/admin
// password change, owner password change): validates against the tenant's
// policy, returns the first failed rule as the error message, or null if ok.
export const validatePassword = async (password: string): Promise<string | null> => {
  const tenantId = getTenantContext();
  const settings = await prisma.settings.findUnique({
    where: { tenantId },
    select: { passwordMinLength: true, passwordRequireDigit: true, passwordRequireUppercase: true, passwordRequireSymbol: true },
  });
  const check = makePasswordSchema(settings).safeParse(password);
  return check.success ? null : check.error.issues[0].message;
};

// Staff PIN policy: 4-6 digits, bcrypt-hashed like passwords before storage.
const pinSchema = z.string().regex(/^\d{4,6}$/, 'PIN must be 4-6 digits');
const STAFF_LOGIN_MODES = ['PASSWORD', 'PIN', 'USER_LIST', 'USER_LIST_PIN'] as const;
type StaffLoginMode = (typeof STAFF_LOGIN_MODES)[number];

// Staff modes and how the caller must prove identity. Owner (email) logins
// are always kind 'password' regardless of the tenant's staffLoginMode.
const staffModeConfig: Record<StaffLoginMode, { kind: 'password' | 'pin' | 'none' }> = {
  PASSWORD: { kind: 'password' },
  PIN: { kind: 'pin' },
  USER_LIST: { kind: 'none' },
  // User list + PIN: identify by tap, prove by PIN.
  USER_LIST_PIN: { kind: 'pin' },
};

// Unknown/blank stored values fall back to PASSWORD so a corrupt Settings row
// can't lock a venue out. USER_LIST/USER_LIST_PIN are first-class modes again
// (manager-unlock-gated tap-to-login, owner decision 2026-11-26 option A) —
// stored rows with them are the feature, not legacy data.
export const mapLegacyStaffLoginMode = (stored: string | null | undefined): StaffLoginMode =>
  (STAFF_LOGIN_MODES as readonly string[]).includes(stored ?? '')
    ? (stored as StaffLoginMode)
    : 'PASSWORD';

// Equalize login timing for unknown usernames: a real bcrypt compare runs
// against this hash of a throwaway constant so unknown-user responses take
// the same time as wrong-password responses. Result is never used.
// Hashed once at startup with the app's own hasher (valid bcrypt by construction).
const DUMMY_PASSWORD_HASH: Promise<string> = hashPassword('timing-equalization-dummy-value');

// GET /api/users - Get all users
usersRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const users = (await db.user.findMany())
      // GDPR-erased tombstones stay in the DB for audit integrity but must not
      // appear as editable rows in the admin list.
      .filter((u) => !isErasedEmail(u.email));
    // Non-admins get the reference shape only (id + name): usernames/emails
    // are credential material. Admins keep the full DTO.
    const userDTOs = isAdminRole(req.user?.role)
      ? toUserDTOArray(users)
      : toUserReferenceDTOArray(users);
    res.json(userDTOs);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching users', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.fetchFailed') });
  }
});

// GET /api/users/staff-list - staff names for tap-to-login (USER_LIST /
// USER_LIST_PIN tenants). NOT public: requires a valid same-tenant Bearer
// token — the manager-unlock session (design option A). No token → 401;
// another tenant's token → 401 (authenticateToken's tenant-claim enforcement).
// Non-admin staff only, minimal fields (publicId/name/role) — no usernames,
// emails, pins.
usersRouter.get('/staff-list', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = req.tenantId ?? 1;
    const users = await db.user.findMany({
      where: { tenantId },
      select: { publicId: true, name: true, role: true }
    });
    logDataAccess('user', req.user?.id ?? 0, 'READ', req.user?.id, req.user?.username);
    res.json(
      users
        .filter(u => !isAdminRole(u.role))
        .map(u => ({ id: u.publicId, name: u.name, role: u.role === 'ADMIN' ? 'Admin' : u.role }))
    );
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching staff list', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: 'Failed to fetch staff list' });
  }
});

// GET /api/users/:id - Get a specific user
usersRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    // :id is a publicId UUID now; non-uuid ids ('me', 'profile', legacy numeric
    // ids) hit this route — answer 400 instead of a Prisma 500/404.
    if (!isPublicId(id)) {
      return res.status(400).json({ error: t('errors:users.notFound') });
    }
    const user = await db.user.findUnique({
      where: { publicId: id }
    });
    
    if (!user) {
      return res.status(404).json({ error: t('errors:users.notFound') });
    }
    
    // Non-admins get the reference shape only (id + name); admins the full DTO
    const userDTO = isAdminRole(req.user?.role) ? toUserDTO(user) : toUserReferenceDTO(user);
    res.json(userDTO);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching user', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.fetchOneFailed') });
  }
});

// POST /api/users - Create a new user
usersRouter.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, username, password, role, email, pin } = req.body as Omit<User, 'id'> & { password: string; email?: string | null; pin?: string | null };

    if (!password) {
      return res.status(400).json({ error: t('errors:users.passwordRequired') });
    }

    const passwordError = await validatePassword(password);
    if (passwordError) {
      return res.status(400).json({ error: passwordError });
    }

    // Optional PIN: 4-6 digits, stored as a bcrypt HASH; empty string clears.
    let pinHash: string | null = null;
    if (pin !== undefined && pin !== null && pin !== '') {
      const pinCheck = pinSchema.safeParse(pin);
      if (!pinCheck.success) {
        return res.status(400).json({ error: t('errors:validation.invalidFormat') });
      }
      pinHash = await hashPassword(pin);
    }

    if (!isValidRole(role)) {
      return res.status(400).json({ error: t('errors:validation.invalidValue') });
    }

    // Operator-injection guard: username must be a plain string before it
    // reaches the duplicate-check where clause.
    if (username && typeof username !== 'string') {
      return res.status(400).json({ error: t('errors:validation.invalidValue') });
    }

    // Check if username already exists
    const existingUser = await db.user.findFirst({
      where: { username }
    });
    
    if (existingUser) {
      return res.status(409).json({ error: t('errors:users.duplicateUsername') });
    }
    
    // Hash the password before storing
    const hashedPassword = await hashPassword(password);
    
    const user = await db.user.create({
      data: {
        tenantId: getTenantContext(),
        name,
        username,
        password: hashedPassword,
        role,
        email: email ? String(email).toLowerCase() : null,
        pin: pinHash
      }
    });
    
    // Log user creation event
    logAuditEvent('USER_CREATED', 'User created via admin', {
      role: user.role,
      correlationId: (req as any).correlationId,
    }, 'medium', { userId: user.id, username: user.username });
    
    // Transform user to DTO to exclude sensitive fields
    const userDTO = toUserDTO(user);
    res.status(201).json(userDTO);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error creating user', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.createFailed') });
  }
});

// PUT /api/users/:id - Update a user
usersRouter.put('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name, username, password, role, currentPassword, email, pin } = req.body as {
      name?: string;
      username?: string;
      password?: string;
      role?: 'Admin' | 'Cashier';
      currentPassword?: string;
      email?: string | null;
      pin?: string | null;
    };

    // :id is a publicId UUID; anything else (legacy numeric ids included) is 400.
    if (!isPublicId(id)) {
      return res.status(400).json({ error: t('errors:users.notFound') });
    }

    // Resolve the target user first: authorization compares Int ids internally.
    const target = await db.user.findUnique({ where: { publicId: id } });
    if (!target) {
      return res.status(404).json({ error: t('errors:users.notFound') });
    }

    // Get authenticated user info
    const authenticatedUserId = Number(req.user?.id);
    const authenticatedUserRole = req.user?.role;
    const targetUserId = target.id;
    
    // Check if user is admin
    const isAdmin = isAdminRole(authenticatedUserRole);
    
    // Authorization check: user can only update their own profile unless they are admin
    // Non-admin users cannot change their own role or any other user's role
    if (role !== undefined && role !== null && !isAdmin) {
      // Log unauthorized role change attempt
      logAuthEvent('FAILED_LOGIN', authenticatedUserId, req.user?.username, false, {
        correlationId: (req as any).correlationId,
        reason: 'Non-admin user attempted to change user role'
      });
      return res.status(403).json({ error: t('errors:authorization.adminPrivilegesRequired') });
    }
    
    // Non-admin users can only update their own profile
    if (!isAdmin && authenticatedUserId !== targetUserId) {
      return res.status(403).json({ error: t('errors:authorization.cannotModifyOtherUser') });
    }
    
    if (role !== undefined && role !== null && !isValidRole(role)) {
      return res.status(400).json({ error: t('errors:validation.invalidValue') });
    }

    // Operator-injection guard: username must be a plain string before it
    // reaches updateData / any Prisma clause.
    if (username && typeof username !== 'string') {
      return res.status(400).json({ error: t('errors:validation.invalidValue') });
    }

    // Get current user data for audit logging before update
    const currentUser = await db.user.findUnique({
      where: { id: targetUserId },
      select: { role: true }
    });
    const previousRole = currentUser?.role || 'unknown';
    
    const updateData: any = {
      name,
      username,
      ...(email !== undefined ? { email: email ? String(email).toLowerCase() : null } : {})
    };
    
    // Only allow role update if user is admin
    if (isAdmin && role !== undefined) {
      updateData.role = role;
    }
    
    // Only hash and update password if provided
    if (password) {
      // Enforce the tenant's policy on new passwords
      const passwordError = await validatePassword(password);
      if (passwordError) {
        return res.status(400).json({ error: passwordError });
      }

      // Verify the current password before allowing a change (admins are
      // exempt: they can reset another user's password without knowing it)
      if (!isAdmin) {
        if (!currentPassword || typeof currentPassword !== 'string') {
          return res.status(400).json({ error: 'currentPassword is required to change the password' });
        }

        const targetUser = await db.user.findUnique({
          where: { id: targetUserId },
          select: { password: true },
        });
        if (!targetUser) {
          return res.status(404).json({ error: t('errors:users.notFound') });
        }

        const currentPasswordValid = await comparePassword(currentPassword, targetUser.password);
        if (!currentPasswordValid) {
          logAuthEvent('PASSWORD_CHANGE', targetUserId, username, false, {
            correlationId: (req as any).correlationId,
            reason: 'currentPassword verification failed',
          });
          return res.status(403).json({ error: 'currentPassword is incorrect' });
        }
      }

      updateData.password = await hashPassword(password);
    }

    // PIN update (admin-managed): hash when non-empty; empty string or null
    // clears it. Non-admins editing their own profile may not touch the PIN.
    if (pin !== undefined) {
      if (!isAdmin) {
        return res.status(403).json({ error: t('errors:authorization.adminPrivilegesRequired') });
      }
      if (pin === null || pin === '') {
        updateData.pin = null;
      } else {
        const pinCheck = pinSchema.safeParse(pin);
        if (!pinCheck.success) {
          return res.status(400).json({ error: t('errors:validation.invalidFormat') });
        }
        updateData.pin = await hashPassword(pin);
      }
    }
    
    const user = await db.user.update({
      where: { id: targetUserId },
      data: updateData
    });
    
    // Log password change event if password was updated
    if (password) {
      // New password = new session lifecycle: bump tokensRevokedAt so every
      // JWT issued before this moment is rejected by authenticateToken (a
      // stolen staff token must not survive a password reset).
      await revokeAllUserTokens(String(targetUserId));
      logAuthEvent('PASSWORD_CHANGE', user.id, user.username, true, {
        correlationId: (req as any).correlationId
      });
    }
    
    // Log role change event if role was updated
    if (isAdmin && role !== undefined && role !== null) {
      // New role = new authorization level: JWTs minted under the old role
      // must die with the change (same lifecycle as a password reset).
      await revokeAllUserTokens(String(targetUserId));
      logAuditEvent('USER_ROLE_CHANGED', 'User role changed via admin', {
        previousRole: previousRole,
        newRole: role,
        targetUserId: user.id,
        correlationId: (req as any).correlationId,
      }, 'high', { userId: authenticatedUserId, username: req.user?.username });
    }
    
    // Transform user to DTO to exclude sensitive fields
    const userDTO = toUserDTO(user);
    res.json(userDTO);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error updating user', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.updateFailed') });
  }
});

// GDPR erasure shared by DELETE /:id and POST /:id/anonymize: erasure (the
// row STAYS, pseudonymous) replaced the old hard delete — a hard db.user.delete
// 500s today on Restrict-FK audit history (TransactionAuditLog etc.), which is
// exactly the history-heavy case GDPR erasure targets. Erasure never breaks an
// FK, so the 500 class is gone. Same route path + 204 shape as before; the
// semantics changed, self/last-admin guards kept.
const eraseTargetUser = async (req: Request, res: Response): Promise<void> => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    if (!isPublicId(id)) {
      return void res.status(400).json({ error: t('errors:users.notFound') });
    }

    // Resolve by publicId: self guard + erasure both run on the Int id.
    const existing = await db.user.findUnique({ where: { publicId: id } });
    if (!existing) {
      return void res.status(404).json({ error: t('errors:users.notFound') });
    }

    // An admin erasing their own account can leave the tenant without any
    // admin (last-admin lockout) — refuse at this choke point.
    if (existing.id === req.user?.id) {
      return void res.status(400).json({ error: t('users.cannotDeleteSelf') });
    }

    // Last-admin guard: anonymize keeps the row but zeroes the password/pin —
    // the only remaining admin must not end up unloggable.
    if (existing.role === 'Admin' || existing.role === 'ADMIN') {
      const otherAdmins = await db.user.count({
        where: { role: { in: ['Admin', 'ADMIN'] }, id: { not: existing.id } },
      });
      if (otherAdmins === 0) {
        return void res.status(400).json({ error: t('users.cannotEraseLastAdmin') });
      }
    }

    logDataAccess('user', existing.id, 'ANONYMIZE', req.user?.id, req.user?.username);

    // Compensates by revoking sessions: tokensRevokedAt=now inside
    // anonymizeUser kills every live JWT for the erased account.
    await anonymizeUser(getTenantContext(), existing.id, String(req.user?.id ?? 'unknown'));

    logAuditEvent('USER_ANONYMIZED', 'User anonymized (GDPR erasure) via admin', {
      targetUserId: existing.id,
      correlationId: (req as any).correlationId,
    }, 'high', { userId: req.user?.id, username: req.user?.username });

    res.status(204).send();
  } catch (error) {
    logError(error instanceof Error ? error : 'Error anonymizing user', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.anonymizeFailed') });
  }
};

// DELETE /api/users/:id — now anonymize-with-204 (GDPR erasure, NOT a hard
// delete; see eraseTargetUser above for why). FE keeps calling this route.
usersRouter.delete('/:id', authenticateToken, requireAdmin, eraseTargetUser);

// POST /api/users/:id/anonymize — explicit individual-erasure route with the
// same guards (explicit verb for audits/runbooks; DELETE is kept for the
// existing FE button).
usersRouter.post('/:id/anonymize', authenticateToken, requireAdmin, eraseTargetUser);

// POST /api/users/login - Login endpoint
// Limiter is dispatched per request: email identifier → owner bucket
// (10/15min per IP), username → staff bucket (100/15min per ip+username).
// listLogin (tap-to-login) runs through authenticateToken FIRST: it requires
// a valid same-tenant Bearer token — the manager-unlock session held in the
// login screen's React state. A tokenless listLogin is 401 (never a session);
// a cross-tenant token is rejected by the middleware's tenant-claim check.
usersRouter.post('/login', loginRateLimiter, (req: Request, res: Response, next: NextFunction) => {
  if ((req.body as any)?.listLogin) return authenticateToken(req, res, next);
  next();
}, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { username, password, pin, mode, listLogin, userId } = req.body as {
      username?: string; password?: string; pin?: string;
      mode?: string; listLogin?: boolean; userId?: string;
    };

    // USER_LIST logins address the staff member by publicId (the gated
    // staff-list endpoint exposes publicId/name/role but NOT usernames —
    // those are credentials).
    if (!username && !(listLogin && userId)) {
      return res.status(400).json({ error: t('errors:auth.missingCredentials') });
    }

    // Operator-injection guard: a JSON body can smuggle Prisma filter
    // objects through username — reject non-string identifiers before they
    // reach any findFirst where clause. Generic error on purpose: do not
    // reveal which field failed.
    if (username && typeof username !== 'string') {
      return res.status(400).json({ error: t('errors:auth.missingCredentials') });
    }
    if (listLogin && userId && !isPublicId(userId)) {
      return res.status(400).json({ error: t('errors:auth.missingCredentials') });
    }

    // Identifier may be a username or an email (owner accounts use email).
    // - EMAIL: GLOBAL lookup across all tenants (raw prisma, not the scoped
    //   client) — on an unbound machine the email is the only thing that
    //   identifies the tenant. Emails must be globally unique (owner
    //   onboarding enforces this). Always a password login; the tenant's
    //   staffLoginMode never applies to the owner.
    // - USERNAME: scoped to the request tenant (machine binding or subdomain).
    //   In cloud mode with no binding at all, usernames can't be resolved —
    //   the owner must log in first to bind the machine. Staff logins must
    //   match the tenant's configured staffLoginMode (PASSWORD | PIN); a
    //   mismatch is a generic 401 so the active mode doesn't leak to
    //   unauthenticated callers beyond what tenant-info exposes.
    const isEmail = String(username).includes('@');
    let user: Awaited<ReturnType<typeof prisma.user.findFirst>> = null;
    if (isEmail) {
      if (!password) {
        return res.status(400).json({ error: t('errors:auth.missingCredentials') });
      }
      user = await prisma.user.findFirst({
        where: { email: String(username).toLowerCase() }
      });
      if (user && isCloudMode()) {
        // A suspended/expired tenant's owner must not learn their password is
        // still valid (credential-validity oracle, token dormant until
        // re-enable). Same generic 401 as a wrong password, checked BEFORE the
        // compare so no hint leaks. Timing: burn a dummy compare like the
        // unknown-user path.
        const ownerTenant = await getTenantById(user.tenantId ?? 1);
        if (isTenantBlocked(ownerTenant)) {
          await comparePassword(String(password), await DUMMY_PASSWORD_HASH);
          logAuthEvent('FAILED_LOGIN', user.id, username, false, {
            correlationId: (req as any).correlationId,
            reason: 'Tenant blocked'
          });
          return void res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        // Re-scope the rest of the request (rehash below, audit lookups) to
        // the email's tenant. Owner token lifetime comes from the tenant's
        // ownerTokenDays setting (1-7 days; default 1 when no settings row).
        return runAsTenant(user.tenantId ?? 1, async () => {
          const ownerSettings = await prisma.settings.findUnique({ where: { tenantId: user!.tenantId ?? 1 } });
          const days = ownerSettings?.ownerTokenDays;
          return loginWithUser(req, res, user!, password, String(username), t, days);
        });
      }
    } else if (!isCloudMode() || req.tenantId !== undefined) {
      const tenantId = req.tenantId ?? 1;
      // Resolve the tenant's staff login mode from its Settings row.
      const settings = await prisma.settings.findUnique({ where: { tenantId } });
      const tenantMode = mapLegacyStaffLoginMode(settings?.staffLoginMode);

      if (mode !== undefined && mode !== tenantMode) {
        // Requested intent doesn't match what the tenant actually runs.
        return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
      }
      const credentialKind = staffModeConfig[tenantMode].kind;

      if (tenantMode === 'USER_LIST' || tenantMode === 'USER_LIST_PIN') {
        // Manager-unlock-gated tap-to-login (owner decision 2026-11-26 A).
        // The Bearer gate already ran for listLogin requests
        // (authenticateToken above) — req.user is the unlocker; re-verify it
        // is a same-tenant OWNER/ADMIN here (defense in depth + audit).
        const unlocker = req.user?.publicId
          ? await db.user.findFirst({ where: { tenantId, publicId: req.user.publicId } })
          : null;
        if (!listLogin || !unlocker || !isAdminRole(unlocker.role)) {
          logAuthEvent('FAILED_LOGIN', unlocker?.id, username ?? String(userId ?? ''), false, {
            correlationId: (req as any).correlationId,
            reason: !listLogin ? 'List login without manager unlock' : 'Unlocker is not OWNER/ADMIN'
          });
          return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        if (!userId || !isPublicId(userId)) {
          return res.status(400).json({ error: t('errors:auth.missingCredentials') });
        }
        user = await db.user.findFirst({ where: { tenantId, publicId: userId } });
        if (!user || isAdminRole(user.role)) {
          // Unknown target or an admin tapped: generic 401. In PIN mode burn
          // a compare so the rejection costs like a wrong PIN.
          if (tenantMode === 'USER_LIST_PIN') {
            await comparePassword(String(pin ?? ''), await DUMMY_PASSWORD_HASH);
          }
          logAuthEvent('FAILED_LOGIN', user?.id, user?.username ?? String(userId ?? ''), false, {
            correlationId: (req as any).correlationId,
            reason: user ? 'Admin attempted list login' : 'List-login target not found'
          });
          return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        if (tenantMode === 'USER_LIST') {
          return finishStaffSessionLogin(req, res, user, t, 'list-login');
        }
        // USER_LIST_PIN: staff member resolved by tap; fall through to the
        // PIN check below (lockout service applies), lookup skipped.
      }

      if (!password && !pin) {
        return res.status(400).json({ error: t('errors:auth.missingCredentials') });
      }

      // USER_LIST_PIN already resolved the tapped user above; the other
      // staff modes look the user up by username here.
      if (tenantMode !== 'USER_LIST_PIN') {
        user = await db.user.findFirst({
          where: { tenantId, username }
        });
      }

      if (credentialKind === 'pin') {
        // PIN mode: staff MUST use a PIN. Password attempts in PIN mode get a
        // clean 401; admins can never PIN-login (they keep the owner path).
        if (pin === undefined || pin === null || String(pin) === '') {
          return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        if (user && isAdminRole(user.role)) {
          logAuthEvent('FAILED_LOGIN', user.id, username, false, {
            correlationId: (req as any).correlationId,
            reason: 'Admin attempted PIN login'
          });
          // Same timing cost as a real compare before rejecting.
          await comparePassword(String(pin), await DUMMY_PASSWORD_HASH);
          return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        if (!user || !user.pin) {
          // Unknown user or no PIN set: burn a bcrypt compare for timing.
          await comparePassword(String(pin), await DUMMY_PASSWORD_HASH);
          logAuthEvent('FAILED_LOGIN', user?.id, username, false, {
            correlationId: (req as any).correlationId,
            reason: user ? 'No PIN set' : 'User not found'
          });
          return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        // Shared by both PIN paths: lock the
        // ACCOUNT before comparing — same generic 401 as a wrong PIN, no hint.
        if (isPinLocked(user.id, user.tenantId ?? 1)) {
          // Timing: burn a bcrypt compare like the wrong-PIN path.
          await comparePassword(String(pin), await DUMMY_PASSWORD_HASH);
          logAuthEvent('FAILED_LOGIN', user.id, username, false, {
            correlationId: (req as any).correlationId,
            reason: 'PIN lockout active'
          });
          return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        const pinValid = await comparePassword(String(pin), user.pin);
        if (!pinValid) {
          recordPinFailure(user.id, user.tenantId ?? 1);
          logAuthEvent('FAILED_LOGIN', user.id, username, false, {
            correlationId: (req as any).correlationId,
            reason: 'Invalid PIN'
          });
          return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        resetPinFailures(user.id, user.tenantId ?? 1);
        return finishStaffSessionLogin(req, res, user, t, tenantMode === 'USER_LIST_PIN' ? 'list-login' : 'pin-login');
      }

      // PASSWORD mode (or legacy request without a mode).
      if (!password) {
        return res.status(400).json({ error: t('errors:auth.missingCredentials') });
      }
      user = await db.user.findFirst({
        where: { tenantId: req.tenantId ?? 1, username }
      });
    } else {
      // Cloud mode, machine not bound, username given: indistinguishable
      // across tenants. Same timing cost as a real lookup, generic error.
      await comparePassword(String(password), await DUMMY_PASSWORD_HASH);
      logAuthEvent('FAILED_LOGIN', undefined, username, false, {
        correlationId: (req as any).correlationId,
        reason: 'Username login on unbound machine'
      });
      return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }
    return loginWithUser(req, res, user, password, String(username), t);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during login', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.loginFailed') });
  }
});

/**
 * Shared login tail: password check, TOTP split, JWT mint, lazy rehash, DTO.
 * Split out so the email (global) and username (tenant-scoped) lookup paths
 * both feed it; runs inside the user's tenant context. tokenDays overrides
 * the 24h default (owner logins use the tenant's ownerTokenDays setting).
 * auditReason tags the LOGIN audit entry (e.g. 'manager-unlock').
 */
const loginWithUser = async (
  req: Request,
  res: Response,
  user: { id: number; publicId: string; username: string; password: string; role: string; tenantId: number | null; totpEnabled: boolean; totpSecret: string | null } | null,
  password: string,
  identifier: string,
  t: (k: string) => string,
  tokenDays?: number,
  auditReason?: string
): Promise<void> => {
  try {
    if (!user) {
      // Timing equalization: run a real bcrypt compare against a dummy hash
      // so unknown-user responses cost the same as wrong-password responses
      // (previously the early return leaked which usernames exist)
      await comparePassword(String(password), await DUMMY_PASSWORD_HASH);

      // Log failed login attempt - user not found
      logAuthEvent('FAILED_LOGIN', undefined, identifier, false, {
        correlationId: (req as any).correlationId,
        reason: 'User not found'
      });
      return void res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }

    // Compare password using bcrypt
    const isPasswordValid = await comparePassword(password, user.password);

    if (!isPasswordValid) {
      // Log failed login attempt - invalid password
      logAuthEvent('FAILED_LOGIN', user.id, identifier, false, {
        correlationId: (req as any).correlationId,
        reason: 'Invalid password'
      });
      return void res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }

    // Tenant row (for the JWT's tenant publicId claim + the response badge).
    // `?? 1` legacy fallback resolves tenant 1's publicId.
    const tenant = req.tenant && req.tenant.id === (user.tenantId ?? 1)
      ? req.tenant
      : await getTenantById(user.tenantId ?? 1);

    // TOTP-enabled accounts: password alone must NOT mint a session token.
    // Issue a 5-minute "pending 2FA" token instead; /login/totp exchanges it
    // plus a valid authenticator code for the real session token.
    if (user.totpEnabled && user.totpSecret) {
      const pendingToken = await new SignJWT({
        id: user.publicId,
        username: user.username,
        role: user.role,
        tenantId: tenant?.publicId,
        pending2fa: true,
        // Email identifier = owner login: the TOTP exchange re-reads
        // ownerTokenDays from Settings to size the session token.
        isOwnerLogin: tokenDays !== undefined
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode(JWT_SECRET));
      logAuthEvent('LOGIN_2FA_PENDING', user.id, user.username, true, {
        correlationId: (req as any).correlationId
      });
      return void res.json({ pending2fa: true, pendingToken });
    }

    // Generate JWT token (claims carry PUBLIC ids; internal ids stay Int)
    const secret = new TextEncoder().encode(JWT_SECRET);
    const token = await new SignJWT({
      id: user.publicId,
      username: user.username,
      role: user.role,
      tenantId: tenant?.publicId
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime(tokenDays ? `${tokenDays >= 1 && tokenDays <= 7 ? tokenDays : 1}d` : '24h')
      .sign(secret);

    // Lazy rehash: upgrade cost-10 (or older) hashes to the current cost.
    // Must never fail the login.
    if (needsRehash(user.password)) {
      try {
        const newHash = await hashPassword(password);
        await db.user.update({ where: { id: user.id }, data: { password: newHash } });
      } catch (rehashError) {
        logError(rehashError instanceof Error ? rehashError : 'Password rehash failed', {
          correlationId: (req as any).correlationId,
        });
      }
    }

    // Log successful login
    logAuthEvent('LOGIN', user.id, user.username, true, {
      correlationId: (req as any).correlationId,
      ...(auditReason ? { reason: auditReason } : {})
    });

    // Transform user to DTO to exclude sensitive fields. tenantSlug/Name tell
    // the frontend which company this machine is bound to (apex-domain cloud).
    const userDTO = toUserDTO(user);
    res.json({
      ...userDTO,
      token,
      tenantSlug: tenant?.slug,
      tenantName: tenant?.name,
      // Access-window close date for the owner banner (ISO, null = no expiry).
      tenantAccessUntil: tenant?.accessUntil instanceof Date ? tenant.accessUntil.toISOString() : null
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during login', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.loginFailed') });
  }
};

/**
 * Manager-unlock tail (tap-to-login, design option A): only OWNER/ADMIN may
 * unlock. Runs through the same bcrypt + rate-limited path as /login —
 * password verification, token mint, rehash stay in loginWithUser; the
 * non-admin rejection is the generic 401 with an ignored (timing-equal)
 * compare, so it leaks neither validity nor role.
 */
const unlockWithUser = async (
  req: Request,
  res: Response,
  user: { id: number; publicId: string; username: string; password: string; role: string; tenantId: number | null; totpEnabled: boolean; totpSecret: string | null } | null,
  password: string,
  identifier: string,
  t: (k: string) => string,
  tokenDays?: number
): Promise<void> => {
  if (!user) {
    await comparePassword(String(password), await DUMMY_PASSWORD_HASH);
    logAuthEvent('FAILED_LOGIN', undefined, identifier, false, {
      correlationId: (req as any).correlationId,
      reason: 'User not found'
    });
    return void res.status(401).json({ error: t('errors:auth.invalidCredentials') });
  }
  if (!isAdminRole(user.role)) {
    // Compare and discard: same cost as a valid unlock, no validity oracle.
    await comparePassword(String(password), user.password);
    logAuthEvent('FAILED_LOGIN', user.id, identifier, false, {
      correlationId: (req as any).correlationId,
      reason: 'Unlock requires OWNER/ADMIN'
    });
    return void res.status(401).json({ error: t('errors:auth.invalidCredentials') });
  }
  return loginWithUser(req, res, user, password, identifier, t, tokenDays, 'manager-unlock');
};

// POST /api/users/unlock - manager unlock for tap-to-login (USER_LIST /
// USER_LIST_PIN tenants). An OWNER/ADMIN password login whose token is held
// in the login screen's React state ONLY (never persisted) and spent on
// staff-list + listLogin calls. Same rate-limited bcrypt path as /login.
usersRouter.post('/unlock', loginRateLimiter, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { username, password } = req.body as { username?: string; password?: string };

    if (!username || !password) {
      return res.status(400).json({ error: t('errors:auth.missingCredentials') });
    }
    // Operator-injection guard (same as /login).
    if (typeof username !== 'string') {
      return res.status(400).json({ error: t('errors:auth.missingCredentials') });
    }

    const isEmail = String(username).includes('@');
    let user: Awaited<ReturnType<typeof prisma.user.findFirst>> = null;
    if (isEmail) {
      // Owner (email) unlock: global lookup, tenant blocked → generic 401,
      // same as the /login email path.
      user = await prisma.user.findFirst({
        where: { email: String(username).toLowerCase() }
      });
      if (user && isCloudMode()) {
        const ownerTenant = await getTenantById(user.tenantId ?? 1);
        if (isTenantBlocked(ownerTenant)) {
          await comparePassword(String(password), await DUMMY_PASSWORD_HASH);
          logAuthEvent('FAILED_LOGIN', user.id, username, false, {
            correlationId: (req as any).correlationId,
            reason: 'Tenant blocked'
          });
          return void res.status(401).json({ error: t('errors:auth.invalidCredentials') });
        }
        return runAsTenant(user.tenantId ?? 1, async () =>
          unlockWithUser(req, res, user!, String(password), username, t));
      }
    } else if (!isCloudMode() || req.tenantId !== undefined) {
      user = await db.user.findFirst({
        where: { tenantId: req.tenantId ?? 1, username }
      });
    } else {
      // Cloud mode, machine not bound: generic, timing-equal.
      await comparePassword(String(password), await DUMMY_PASSWORD_HASH);
      logAuthEvent('FAILED_LOGIN', undefined, username, false, {
        correlationId: (req as any).correlationId,
        reason: 'Unlock on unbound machine'
      });
      return void res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }
    return unlockWithUser(req, res, user, String(password), username, t);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during unlock', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.loginFailed') });
  }
});

/**
 * Self-service password reset (email-token flow). Both routes are PRE-AUTH,
 * tenant-scoped (slug header / subdomain), rate-limited like /login, and give
 * no account oracle: forgot always answers 200 { ok: true }; reset answers
 * one generic 401 for unknown user, unknown/expired/used token alike.
 * Tokens are single-use (usedAt, not unique) sha256 hex digests; the plaintext
 * token exists only in the email.
 */
const RESET_TOKEN_TTL_MS = 45 * 60 * 1000;
const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
// Burn cost for the "miss" paths so responses cost the same as the hit path.
const burnResetHash = (): string => sha256Hex(randomBytes(32).toString('hex'));

// POST /api/users/password/forgot — step 1: request a reset token by email.
usersRouter.post('/password/forgot', loginRateLimiter, async (req: Request, res: Response) => {
  try {
    const { username } = req.body as { username?: unknown };
    // Operator-injection guard, same style as /login.
    if (!username || typeof username !== 'string') {
      return res.status(400).json({ error: req.t('errors:auth.missingCredentials') });
    }
    const user = await db.user.findFirst({
      where: { OR: [{ username }, { email: username.toLowerCase() }] },
    });
    if (user?.email) {
      const token = randomBytes(32).toString('hex');
      // One active token per user: spend previous unused ones on each issue.
      await db.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await db.passwordResetToken.create({
        data: {
          tenantId: getTenantContext(),
          userId: user.id,
          tokenHash: sha256Hex(token),
          expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        },
      });
      await recordAudit({
        action: 'PASSWORD_RESET_REQUESTED',
        tenantId: req.tenantId ?? null,
        tenantName: req.tenant?.name ?? null,
        detail: `username=${user.username}`,
      });
      const baseUrl = process.env.URL || 'http://localhost:3001';
      const resetLink = `${baseUrl}/#reset=${token}`;
      // ponytail: direct sendEmail instead of EmailQueue — the queue is
      // receipt-bound (required receiptId FK, worker mirrors status onto the
      // Receipt row); queueing reset emails needs a schema change that is out
      // of scope here. Per-tenant SMTP config still applies. Upgrade path:
      // make EmailQueue.receiptId nullable + guard worker receipt updates.
      void sendEmail({
        to: user.email,
        subject: 'AssoPOS — password reset',
        text: `A password reset was requested for your account.\n\nReset link: ${resetLink}\n\nThe link is valid for 45 minutes. If you did not request this, ignore this email.`,
        html: `<p>A password reset was requested for your account.</p><p><a href="${resetLink}">Reset your password</a></p><p>Or use this token: <code>${token}</code></p><p>The link is valid for 45 minutes. If you did not request this, ignore this email.</p>`,
      }).catch((error) => {
        logError(error instanceof Error ? error : 'Password reset email failed', {
          correlationId: (req as any).correlationId,
        });
      });
    } else {
      // No account / no email: burn the same hash cost, send nothing.
      burnResetHash();
    }
    // Identical body whether or not the user exists — no account oracle.
    return res.status(200).json({ ok: true });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error requesting password reset', {
      correlationId: (req as any).correlationId,
    });
    return res.status(500).json({ error: req.t('errors:users.loginFailed') });
  }
});

// POST /api/users/password/reset — step 2: spend the token, set the new
// password, kill every existing session for the user (tokensRevokedAt bump,
// same as the platform console reset).
usersRouter.post('/password/reset', loginRateLimiter, async (req: Request, res: Response) => {
  try {
    const { username, token, newPassword } = req.body as Record<string, unknown>;
    if (!username || !token || !newPassword
      || typeof username !== 'string' || typeof token !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({ error: req.t('errors:auth.missingCredentials') });
    }
    // Same password policy as every other password-setting site.
    const passwordError = await validatePassword(newPassword);
    if (passwordError) {
      return res.status(400).json({ error: passwordError });
    }
    const user = await db.user.findFirst({
      where: { OR: [{ username }, { email: username.toLowerCase() }] },
    });
    const resetToken = user
      ? await db.passwordResetToken.findFirst({
          where: {
            userId: user.id,
            tokenHash: sha256Hex(token),
            usedAt: null,
            expiresAt: { gt: new Date() },
          },
        })
      : null;
    if (!user || !resetToken) {
      // Unknown user, wrong/expired/already-used token: one generic 401 —
      // no oracle distinction. Cross-tenant tokens fail-closed here too: the
      // scoped lookup never sees another tenant's rows.
      burnResetHash();
      return res.status(401).json({ error: req.t('errors:auth.invalidResetToken') });
    }
    await db.passwordResetToken.update({
      where: { id: resetToken.id },
      data: { usedAt: new Date() },
    });
    await db.user.update({
      where: { id: user.id },
      data: { password: await hashPassword(newPassword), tokensRevokedAt: new Date() },
    });
    await recordAudit({
      action: 'PASSWORD_RESET_COMPLETED',
      tenantId: req.tenantId ?? null,
      tenantName: req.tenant?.name ?? null,
      detail: `username=${user.username} ip=${req.ip ?? 'unknown'}`,
    });
    return res.status(200).json({ ok: true });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error resetting password', {
      correlationId: (req as any).correlationId,
    });
    return res.status(500).json({ error: req.t('errors:users.loginFailed') });
  }
});

/**
 * Staff session helper: PIN logins bypass loginWithUser's password check, so
 * they mint the session (and tenant badge) here.
 * Staff tokens stay 24h regardless of ownerTokenDays.
 * auditReason tags the LOGIN audit entry (e.g. 'list-login').
 */
const finishStaffSessionLogin = async (
  req: Request,
  res: Response,
  user: { id: number; publicId: string; username: string; password: string; role: string; tenantId: number | null; totpEnabled: boolean; totpSecret: string | null; pin: string | null },
  t: (k: string) => string,
  auditReason?: string
): Promise<void> => {
  try {
    const tenant = await getTenantById(user.tenantId ?? 1);
    // TOTP-enabled staff keep the second factor even in PIN mode.
    if (user.totpEnabled && user.totpSecret) {
      const pendingToken = await new SignJWT({
        id: user.publicId,
        username: user.username,
        role: user.role,
        tenantId: tenant?.publicId,
        pending2fa: true
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode(JWT_SECRET));
      logAuthEvent('LOGIN_2FA_PENDING', user.id, user.username, true, {
        correlationId: (req as any).correlationId
      });
      return void res.json({ pending2fa: true, pendingToken });
    }

    const secret = new TextEncoder().encode(JWT_SECRET);
    const token = await new SignJWT({
      id: user.publicId,
      username: user.username,
      role: user.role,
      tenantId: tenant?.publicId
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(secret);
    logAuthEvent('LOGIN', user.id, user.username, true, {
      correlationId: (req as any).correlationId,
      ...(auditReason ? { reason: auditReason } : {})
    });
    res.json({
      ...toUserDTO(user),
      token,
      tenantSlug: tenant?.slug,
      tenantName: tenant?.name,
      // Access-window close date for the owner banner (ISO, null = no expiry).
      tenantAccessUntil: tenant?.accessUntil instanceof Date ? tenant.accessUntil.toISOString() : null
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during staff login', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.loginFailed') });
  }
};

// POST /api/users/login/totp - second factor: exchange pending 2FA token + code
usersRouter.post('/login/totp', totpRateLimiter, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { pendingToken, code } = req.body;
    if (!pendingToken || !code) {
      return res.status(400).json({ error: t('errors:auth.missingCredentials') });
    }

    const secret = new TextEncoder().encode(JWT_SECRET);
    const { payload } = await jwtVerify(pendingToken, secret)
      .catch(() => { throw Object.assign(new Error('invalid'), { status: 401 }); });

    if (!payload.pending2fa) {
      return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }

    // Claims are PUBLIC ids now; anything else is a legacy/foreign token.
    if (typeof payload.id !== 'string' || typeof payload.tenantId !== 'string') {
      return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }

    // Re-scope to the pending token's tenant, resolved by its publicId claim.
    const tokenTenant = await getTenantByPublicId(payload.tenantId);
    if (!tokenTenant) {
      return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }
    const user = await runAsTenant(tokenTenant.id, () =>
      db.user.findFirst({
        where: { publicId: payload.id as string, tenantId: tokenTenant.id }
      }));
    if (!user?.totpEnabled || !user.totpSecret || !verifyTotp(String(code), user.totpSecret)) {
      logAuthEvent('LOGIN_2FA_FAILED', user?.id, String(payload.username), false, {
        correlationId: (req as any).correlationId
      });
      return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }

    // Same tenant-status gate as the owner email path: a pending 2FA token
    // minted while the tenant was active must not complete once it's disabled
    // or expired. Checked before the exchange; no hint it's the tenant.
    const tenant = await getTenantById(user.tenantId ?? 1);
    if (isTenantBlocked(tenant)) {
      return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }

    // One-time pendingToken: hash it into the RevokedToken table on exchange,
    // reject re-use (TOTP replay via the same pendingToken, e.g. an intercept
    // being replayed within the 5m TTL). Fail-closed: write errors reject.
    try {
      await prisma.revokedToken.create({
        data: {
          tenantId: tokenTenant.id,
          tokenDigest: createHash('sha256').update(pendingToken).digest('hex'),
          userId: user.id,
          expiresAt: new Date((payload.exp as number) * 1000),
        }
      });
    } catch (e) {
      // Duplicate digest (unique constraint) = already consumed → replay.
      logSecurityAlert('TOTP_TOKEN_REPLAY', 'Replayed pending 2FA token rejected', {
        correlationId: (req as any).correlationId, userId: user.id, username: user.username
      }, 'high');
      return res.status(401).json({ error: t('errors:auth.invalidCredentials') });
    }

    // Owner (email-flagged) pending tokens inherit the tenant's
    // ownerTokenDays window; staff exchanges stay 24h. The pending token
    // carries isOwnerLogin because the code path here can't re-derive it.
    const isOwnerLogin = Boolean(payload.isOwnerLogin);
    let tokenDays: number | undefined;
    if (isOwnerLogin) {
      const ownerSettings = await runAsTenant(tokenTenant.id, () =>
        prisma.settings.findUnique({ where: { tenantId: tokenTenant.id } }));
      tokenDays = ownerSettings?.ownerTokenDays;
    }
    const token = await new SignJWT({
      id: user.publicId,
      username: user.username,
      role: user.role,
      tenantId: tokenTenant.publicId
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime(
        isOwnerLogin
          ? `${tokenDays && tokenDays >= 1 && tokenDays <= 7 ? tokenDays : 1}d`
          : '24h'
      )
      .sign(secret);

    logAuthEvent('LOGIN', user.id, user.username, true, {
      correlationId: (req as any).correlationId
    });
    res.json({
      ...toUserDTO(user),
      token,
      tenantSlug: tenant?.slug,
      tenantName: tenant?.name,
      // Access-window close date for the owner banner (ISO, null = no expiry).
      tenantAccessUntil: tenant?.accessUntil instanceof Date ? tenant.accessUntil.toISOString() : null
    });
  } catch (error: any) {
    if (error?.status === 401) {
      return res.status(401).json({ error: req.t ? req.t('errors:auth.invalidCredentials') : 'Invalid credentials' });
    }
    logError(error instanceof Error ? error : 'Error during 2FA login', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.loginFailed') });
  }
});

// GET /api/users/me/totp/status — read-only enrollment probe for the Security
// settings page, so it can show only the applicable action. The enroll GET
// below generates a fresh secret, so it cannot double as a status check.
usersRouter.get('/me/totp/status', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const me = await db.user.findFirst({
      where: { id: req.user!.id },
      select: { totpEnabled: true },
    });
    if (!me) return res.status(404).json({ error: t('errors:auth.userNotFound') });
    res.json({ totpEnabled: Boolean(me.totpEnabled) });
  } catch (error) {
    logError(error instanceof Error ? error : 'TOTP status check failed', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: 'TOTP status check failed' });
  }
});

// GET /api/users/me/totp - start enrollment: returns QR (data URL) + secret.
// Secret is NOT enabled until verify below — half-finished enrollments can't lock anyone out.
usersRouter.get('/me/totp', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const me = await db.user.findFirst({ where: { id: req.user!.id } });
    if (!me) return res.status(404).json({ error: t('errors:auth.userNotFound') });
    if (me.totpEnabled) {
      return res.status(400).json({ error: 'TOTP already enabled — disable it first' });
    }
    const secret = generateTotpSecret();
    // Store candidate secret unenabled; user confirms with a code next.
    await db.user.update({ where: { id: me.id }, data: { totpSecret: secret, totpEnabled: false } });
    const issuer = process.env.TOTP_ISSUER || 'AssoPOS';
    const uri = totpKeyUri(me.email || me.username, issuer, secret);
    const qrDataUrl = await QRCode.toDataURL(uri);
    res.json({ secret, otpauthUri: uri, qrDataUrl });
  } catch (error) {
    logError(error instanceof Error ? error : 'TOTP enroll start failed', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: 'TOTP enrollment failed' });
  }
});

// POST /api/users/me/totp/verify - confirm enrollment with a code from the app
usersRouter.post('/me/totp/verify', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'Missing code' });
    const me = await db.user.findFirst({ where: { id: req.user!.id } });
    if (!me?.totpSecret || me.totpEnabled) {
      return res.status(400).json({ error: 'No pending TOTP enrollment' });
    }
    if (!verifyTotp(String(code), me.totpSecret)) {
      return res.status(401).json({ error: 'Invalid code' });
    }
    await db.user.update({ where: { id: me.id }, data: { totpEnabled: true } });
    logAuthEvent('TOTP_ENROLL', me.id, me.username, true, {
      correlationId: (req as any).correlationId
    });
    res.json({ totpEnabled: true });
  } catch (error) {
    logError(error instanceof Error ? error : 'TOTP verify failed', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: 'TOTP verification failed' });
  }
});

// DELETE /api/users/me/totp - disable 2FA (requires a valid current code)
usersRouter.delete('/me/totp', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { code } = req.body;
    const me = await db.user.findFirst({ where: { id: req.user!.id } });
    if (!me?.totpEnabled || !me.totpSecret) {
      return res.status(400).json({ error: 'TOTP not enabled' });
    }
    if (!code || !verifyTotp(String(code), me.totpSecret)) {
      return res.status(401).json({ error: 'Invalid code' });
    }
    await db.user.update({ where: { id: me.id }, data: { totpEnabled: false, totpSecret: null } });
    logAuthEvent('TOTP_DISABLED', me.id, me.username, true, {
      correlationId: (req as any).correlationId
    });
    res.json({ totpEnabled: false });
  } catch (error) {
    logError(error instanceof Error ? error : 'TOTP disable failed', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: 'TOTP disable failed' });
  }
});

// POST /api/auth/logout - Logout endpoint
usersRouter.post('/auth/logout', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Extract token from Authorization header
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: t('errors:auth.tokenMissing') });
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix

    // Get user ID from request (attached by auth middleware)
    const userId = req.user?.id;
    
    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    // Decode the JWT to get the expiration time
    const secret = new TextEncoder().encode(JWT_SECRET);
    const { payload } = await jwtVerify(token, secret);
    
    // Extract expiration time from the JWT payload
    const expiresAt = payload.exp ? new Date(payload.exp * 1000) : new Date(Date.now() + 24 * 60 * 60 * 1000);

    // Revoke the token using the token blacklist service
    await revokeToken(token, userId.toString(), expiresAt);
    
    // Log logout event
    logAuthEvent('LOGOUT', userId, req.user?.username, true, {
      correlationId: (req as any).correlationId
    });

    // Return success response
    res.status(200).json({ message: t('errors:api.success.logoutSuccess') });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during logout', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.logoutFailed') });
  }
});

// GET /api/users/:id/receipt-preference - Get user's receipt preference
usersRouter.get('/:id/receipt-preference', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    // :id is a publicId UUID; legacy numeric ids fail closed with 400.
    if (!isPublicId(id)) {
      return res.status(400).json({ error: t('errors:users.invalidId') });
    }
    const target = await db.user.findUnique({
      where: { publicId: id },
      select: { id: true }
    });
    if (!target) {
      return res.status(404).json({ error: t('errors:users.notFound') });
    }
    const authenticatedUserId = Number(req.user?.id);
    const authenticatedUserRole = req.user?.role;
    const targetUserId = target.id;
    const isAdmin = isAdminRole(authenticatedUserRole);

    if (!isAdmin && authenticatedUserId !== targetUserId) {
      return res.status(403).json({ error: t('errors:authorization.cannotAccessOtherUser') });
    }

    const user = await db.user.findUnique({
      where: { id: targetUserId },
      select: { receiptFromPaymentDefault: true }
    });

    if (!user) {
      return res.status(404).json({ error: t('errors:users.notFound') });
    }

    res.json({ receiptFromPaymentDefault: user.receiptFromPaymentDefault });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching receipt preference', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.receiptPreferenceFetchFailed') });
  }
});

// PUT /api/users/:id/receipt-preference - Update user's receipt preference
usersRouter.put('/:id/receipt-preference', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { receiptFromPaymentDefault } = req.body;
    // :id is a publicId UUID; legacy numeric ids fail closed with 400.
    if (!isPublicId(id)) {
      return res.status(400).json({ error: t('errors:users.invalidId') });
    }
    const target = await db.user.findUnique({
      where: { publicId: id },
      select: { id: true }
    });
    if (!target) {
      return res.status(404).json({ error: t('errors:users.notFound') });
    }
    const authenticatedUserId = Number(req.user?.id);
    const authenticatedUserRole = req.user?.role;
    const targetUserId = target.id;
    const isAdmin = isAdminRole(authenticatedUserRole);

    if (!isAdmin && authenticatedUserId !== targetUserId) {
      return res.status(403).json({ error: t('errors:authorization.cannotModifyOtherUser') });
    }

    if (receiptFromPaymentDefault !== null && receiptFromPaymentDefault !== undefined && typeof receiptFromPaymentDefault !== 'boolean') {
      return res.status(400).json({ error: t('errors:users.invalidReceiptPreference') });
    }

    const existingUser = await db.user.findUnique({
      where: { id: targetUserId }
    });

    if (!existingUser) {
      return res.status(404).json({ error: t('errors:users.notFound') });
    }

    const user = await db.user.update({
      where: { id: targetUserId },
      data: { receiptFromPaymentDefault: receiptFromPaymentDefault ?? null }
    });

    logAuditEvent('USER_UPDATED', 'User receipt preference updated', {
      targetUserId: user.id,
      receiptFromPaymentDefault: receiptFromPaymentDefault,
      correlationId: (req as any).correlationId,
    }, 'low', { userId: authenticatedUserId, username: req.user?.username });

    res.json({ receiptFromPaymentDefault: user.receiptFromPaymentDefault });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error updating receipt preference', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.receiptPreferenceUpdateFailed') });
  }
});

// POST /api/auth/revoke-all - Revoke all tokens for a user (admin only)
usersRouter.post('/auth/revoke-all', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { userId } = req.body;

    // userId is a publicId now; resolve to the Int id the blacklist uses.
    const resolvedId = await resolveUserIdByPublicId(userId);
    if (!resolvedId) {
      return res.status(400).json({ error: t('errors:users.userIdRequired') });
    }

    // Revoke all tokens for the target user
    await revokeAllUserTokens(String(resolvedId));
    
    // Return success response
    res.status(200).json({ message: t('errors:users.tokensRevoked') });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error revoking all tokens', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:users.revokeFailed') });
  }
});

export default usersRouter;
