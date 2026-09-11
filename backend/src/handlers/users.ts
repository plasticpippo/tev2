import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { db } from '../db';
import type { User } from '../types';
import { hashPassword, comparePassword, needsRehash } from '../utils/password';
import { authenticateToken } from '../middleware/auth';
import { isAdminRole, isValidRole } from '../middleware/authorization';
import { requireAdmin } from '../middleware/authorization';
import { authRateLimiter } from '../middleware/rateLimiter';
import { revokeToken, revokeAllUserTokens } from '../services/tokenBlacklistService';
import { z } from 'zod';
import { validateJwtSecret } from '../utils/jwtSecretValidation';
import { logError, logAuthEvent, logDataAccess, logAuditEvent } from '../utils/logger';
import { toUserDTO, toUserDTOArray } from '../types/dto';

// Validate JWT_SECRET at module load time - fail fast if invalid
validateJwtSecret();

const JWT_SECRET = process.env.JWT_SECRET!;

export const usersRouter = express.Router();

// Password policy: new/changed passwords must be at least 12 chars
const passwordSchema = z.string().min(12, 'Password must be at least 12 characters');

// Equalize login timing for unknown usernames: a real bcrypt compare runs
// against this hash of a throwaway constant so unknown-user responses take
// the same time as wrong-password responses. Result is never used.
// Hashed once at startup with the app's own hasher (valid bcrypt by construction).
const DUMMY_PASSWORD_HASH: Promise<string> = hashPassword('timing-equalization-dummy-value');

// GET /api/users - Get all users
usersRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const users = await db.user.findMany();
    // Transform users to DTOs to exclude sensitive fields
    const userDTOs = toUserDTOArray(users);
    res.json(userDTOs);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching users', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.fetchFailed') });
  }
});

// GET /api/users/:id - Get a specific user
usersRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const user = await db.user.findUnique({
      where: { id: Number(id) }
    });
    
    if (!user) {
      return res.status(404).json({ error: t('users.notFound') });
    }
    
    // Transform user to DTO to exclude sensitive fields
    const userDTO = toUserDTO(user);
    res.json(userDTO);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching user', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.fetchOneFailed') });
  }
});

// POST /api/users - Create a new user
usersRouter.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, username, password, role } = req.body as Omit<User, 'id'> & { password: string };
    
    if (!password) {
      return res.status(400).json({ error: t('users.passwordRequired') });
    }

    const passwordCheck = passwordSchema.safeParse(password);
    if (!passwordCheck.success) {
      return res.status(400).json({ error: passwordCheck.error.issues[0].message });
    }

    if (!isValidRole(role)) {
      return res.status(400).json({ error: t('errors.validation.invalidValue') });
    }
    
    // Check if username already exists
    const existingUser = await db.user.findFirst({
      where: { username }
    });
    
    if (existingUser) {
      return res.status(409).json({ error: t('users.duplicateUsername') });
    }
    
    // Hash the password before storing
    const hashedPassword = await hashPassword(password);
    
    const user = await db.user.create({
      data: {
        tenantId: getTenantContext() ?? 1,
        name,
        username,
        password: hashedPassword,
        role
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
    res.status(500).json({ error: t('users.createFailed') });
  }
});

// PUT /api/users/:id - Update a user
usersRouter.put('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name, username, password, role, currentPassword } = req.body as {
      name?: string;
      username?: string;
      password?: string;
      role?: 'Admin' | 'Cashier';
      currentPassword?: string;
    };
    
    // Get authenticated user info
    const authenticatedUserId = Number(req.user?.id);
    const authenticatedUserRole = req.user?.role;
    const targetUserId = Number(id);
    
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
      return res.status(403).json({ error: t('errors.authorization.adminPrivilegesRequired') });
    }
    
    // Non-admin users can only update their own profile
    if (!isAdmin && authenticatedUserId !== targetUserId) {
      return res.status(403).json({ error: t('errors.authorization.cannotModifyOtherUser') });
    }
    
    if (role !== undefined && role !== null && !isValidRole(role)) {
      return res.status(400).json({ error: t('errors.validation.invalidValue') });
    }

    // Get current user data for audit logging before update
    const currentUser = await db.user.findUnique({
      where: { id: targetUserId },
      select: { role: true }
    });
    const previousRole = currentUser?.role || 'unknown';
    
    const updateData: any = {
      name,
      username
    };
    
    // Only allow role update if user is admin
    if (isAdmin && role !== undefined) {
      updateData.role = role;
    }
    
    // Only hash and update password if provided
    if (password) {
      // Enforce min length on new passwords
      const passwordCheck = passwordSchema.safeParse(password);
      if (!passwordCheck.success) {
        return res.status(400).json({ error: passwordCheck.error.issues[0].message });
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
          return res.status(404).json({ error: t('users.notFound') });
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
    
    const user = await db.user.update({
      where: { id: targetUserId },
      data: updateData
    });
    
    // Log password change event if password was updated
    if (password) {
      logAuthEvent('PASSWORD_CHANGE', user.id, user.username, true, {
        correlationId: (req as any).correlationId
      });
    }
    
    // Log role change event if role was updated
    if (isAdmin && role !== undefined && role !== null) {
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
    res.status(500).json({ error: t('users.updateFailed') });
  }
});

// DELETE /api/users/:id - Delete a user
usersRouter.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    
    // Get user info before deletion for logging
    const user = await db.user.findUnique({
      where: { id: Number(id) }
    });
    
    if (user) {
      // Log user deletion event
      logDataAccess('user', user.id, 'DELETE', req.user?.id, req.user?.username);
    }
    
    await db.user.delete({
      where: { id: Number(id) }
    });
    
    res.status(204).send();
  } catch (error) {
    logError(error instanceof Error ? error : 'Error deleting user', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.deleteFailed') });
  }
});

// POST /api/users/login - Login endpoint
usersRouter.post('/login', authRateLimiter, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { username, password } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ error: t('auth.missingCredentials') });
    }
    
    // Find user by username only
    // TENANT-MERGE: switch to tenant-scoped user lookup once User.tenantId
    // exists: db.user.findFirst({ where: { tenantId: getTenantId(req), username } })
    const user = await db.user.findFirst({
      where: {
        username
      }
    });
    
    if (!user) {
      // Timing equalization: run a real bcrypt compare against a dummy hash
      // so unknown-user responses cost the same as wrong-password responses
      // (previously the early return leaked which usernames exist)
      await comparePassword(String(password), await DUMMY_PASSWORD_HASH);

      // Log failed login attempt - user not found
      logAuthEvent('FAILED_LOGIN', undefined, username, false, {
        correlationId: (req as any).correlationId,
        reason: 'User not found'
      });
      return res.status(401).json({ error: t('auth.invalidCredentials') });
    }
    
    // Compare password using bcrypt
    const isPasswordValid = await comparePassword(password, user.password);
    
    if (!isPasswordValid) {
      // Log failed login attempt - invalid password
      logAuthEvent('FAILED_LOGIN', user.id, username, false, {
        correlationId: (req as any).correlationId,
        reason: 'Invalid password'
      });
      return res.status(401).json({ error: t('auth.invalidCredentials') });
    }
    
    // Generate JWT token
    const secret = new TextEncoder().encode(JWT_SECRET);
    const token = await new SignJWT({
      id: user.id,
      username: user.username,
      role: user.role,
      // TENANT-MERGE: user.tenantId becomes a real column post-merge; until
      // then every user belongs to tenant 1 (single-tenant default).
      tenantId: (user as any).tenantId ?? 1
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('24h')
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
      correlationId: (req as any).correlationId
    });

    // Transform user to DTO to exclude sensitive fields
    const userDTO = toUserDTO(user);
    res.json({
      ...userDTO,
      token
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during login', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.loginFailed') });
  }
});

// POST /api/auth/logout - Logout endpoint
usersRouter.post('/auth/logout', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Extract token from Authorization header
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: t('auth.tokenMissing') });
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix

    // Get user ID from request (attached by auth middleware)
    const userId = req.user?.id;
    
    if (!userId) {
      return res.status(401).json({ error: t('auth.userNotFound') });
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
    res.status(200).json({ message: t('api.success.logoutSuccess') });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error during logout', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.logoutFailed') });
  }
});

// GET /api/users/:id/receipt-preference - Get user's receipt preference
usersRouter.get('/:id/receipt-preference', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const authenticatedUserId = Number(req.user?.id);
    const authenticatedUserRole = req.user?.role;
    const targetUserId = Number(id);
    const isAdmin = isAdminRole(authenticatedUserRole);

    if (!isAdmin && authenticatedUserId !== targetUserId) {
      return res.status(403).json({ error: t('errors.authorization.cannotAccessOtherUser') });
    }

    if (isNaN(targetUserId)) {
      return res.status(400).json({ error: t('users.invalidId') });
    }

    const user = await db.user.findUnique({
      where: { id: targetUserId },
      select: { receiptFromPaymentDefault: true }
    });

    if (!user) {
      return res.status(404).json({ error: t('users.notFound') });
    }

    res.json({ receiptFromPaymentDefault: user.receiptFromPaymentDefault });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching receipt preference', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.receiptPreferenceFetchFailed') });
  }
});

// PUT /api/users/:id/receipt-preference - Update user's receipt preference
usersRouter.put('/:id/receipt-preference', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { receiptFromPaymentDefault } = req.body;
    const authenticatedUserId = Number(req.user?.id);
    const authenticatedUserRole = req.user?.role;
    const targetUserId = Number(id);
    const isAdmin = isAdminRole(authenticatedUserRole);

    if (!isAdmin && authenticatedUserId !== targetUserId) {
      return res.status(403).json({ error: t('errors.authorization.cannotModifyOtherUser') });
    }

    if (isNaN(targetUserId)) {
      return res.status(400).json({ error: t('users.invalidId') });
    }

    if (receiptFromPaymentDefault !== null && receiptFromPaymentDefault !== undefined && typeof receiptFromPaymentDefault !== 'boolean') {
      return res.status(400).json({ error: t('users.invalidReceiptPreference') });
    }

    const existingUser = await db.user.findUnique({
      where: { id: targetUserId }
    });

    if (!existingUser) {
      return res.status(404).json({ error: t('users.notFound') });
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
    res.status(500).json({ error: t('users.receiptPreferenceUpdateFailed') });
  }
});

// POST /api/auth/revoke-all - Revoke all tokens for a user (admin only)
usersRouter.post('/auth/revoke-all', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { userId } = req.body;
    
    if (!userId) {
      return res.status(400).json({ error: t('users.userIdRequired') });
    }
    
    // Revoke all tokens for the target user
    await revokeAllUserTokens(userId.toString());
    
    // Return success response
    res.status(200).json({ message: t('users.tokensRevoked') });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error revoking all tokens', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('users.revokeFailed') });
  }
});

export default usersRouter;
