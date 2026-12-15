import { makeApiRequest, apiUrl, getAuthHeaders, notifyUpdates, tenantSlugHeaders } from './apiBase';
import { updatePersistedState } from '../utils/persistState';
import type { User } from '../../shared/types';
import i18n from '../src/i18n';

// The role is a free string on User; both 'ADMIN' and 'Admin' spellings exist
// in the data (backend authorization.ts accepts both). Normalize to the
// shared-type 'Admin' | 'Cashier' at this boundary so every `role === 'Admin'`
// check in the app works regardless of how the row was seeded.
const normalizeRole = (role: string): User['role'] =>
  role === 'ADMIN' || role === 'Admin' ? 'Admin' : 'Cashier';

const normalizeUser = (u: any): User => ({ ...u, role: normalizeRole(u.role) });

// Error for a non-ok login-family response, carrying the HTTP status (the
// UI branches on status, never message text) and Retry-After in seconds on
// 429s so the rate-limit message can show the actual wait.
const loginError = (response: Response, message: string): Error & { status?: number; retryAfter?: number } => {
  const err = new Error(message) as Error & { status?: number; retryAfter?: number };
  err.status = response.status;
  const retryAfter = parseInt(response.headers.get('Retry-After') || '', 10);
  if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfter = retryAfter;
  return err;
};

// Users
export const getUsers = async (): Promise<User[]> => {
  const cacheKey = 'getUsers';
  try {
    const result = await makeApiRequest(apiUrl('/api/users'), { headers: getAuthHeaders() }, cacheKey);
    return result;
  } catch (error) {
    console.error(i18n.t('userService.errorFetchingUsers'), error);
    throw error;
  }
};

export const saveUser = async (user: Omit<User, 'id'> & { id?: string }): Promise<User> => {
  try {
    const method = user.id ? 'PUT' : 'POST';
    const url = user.id ? apiUrl(`/api/users/${user.id}`) : apiUrl('/api/users');
    
    const response = await fetch(url, {
      method,
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(user)
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }
    const savedUser = await response.json();
    notifyUpdates();
    return savedUser;
  } catch (error) {
    console.error(i18n.t('userService.errorSavingUser'), error);
    throw error;
  }
};

export const deleteUser = async (userId: string): Promise<{ success: boolean; message?: string }> => {
  try {
    const response = await fetch(apiUrl(`/api/users/${userId}`), {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }
    notifyUpdates();
    return { success: true };
  } catch (error) {
    console.error(i18n.t('userService.errorDeletingUser'), error);
    return { success: false, message: error instanceof Error ? error.message : i18n.t('userService.failedDeleteUser') };
  }
};

// Staff login request extras: mode ('PASSWORD'|'PIN'|'USER_LIST'|'USER_LIST_PIN'),
// pin for PIN-based modes, listLogin+userId for list modes (tap-to-login).
// token is the manager-unlock Bearer token: sent as the Authorization header,
// never in the body and never persisted. Owner email login ignores them all.
export interface LoginOptions {
  mode?: 'PASSWORD' | 'PIN' | 'USER_LIST' | 'USER_LIST_PIN';
  pin?: string;
  listLogin?: boolean;
  userId?: string;
  token?: string;
}

export const login = async (username: string, password: string, opts: LoginOptions = {}): Promise<User & { pending2fa?: boolean; pendingToken?: string }> => {
  try {
    // token rides the Authorization header only — strip it from the body.
    const { token, ...bodyOpts } = opts;
    const response = await fetch(apiUrl('/api/users/login'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...tenantSlugHeaders(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: 'include',
      body: JSON.stringify({ username, password, ...bodyOpts })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw loginError(response, errorMessage);
    }
    const userData = normalizeUser(await response.json());
    if ((userData as any).pending2fa) {
      // Second factor required — caller must complete loginTotp().
      return { pending2fa: true, pendingToken: (userData as any).pendingToken } as any;
    }
    // Store user + token in the persisted-state envelope for API authentication.
    // tenantSlug/Name from the response bind this machine to the company
    // (apex-domain cloud); harmless no-ops in single-tenant mode.
    updatePersistedState({
      currentUser: userData,
      authToken: (userData as any).token ?? null,
      tenantSlug: (userData as any).tenantSlug ?? null,
      tenantName: (userData as any).tenantName ?? null,
      tenantAccessUntil: (userData as any).tenantAccessUntil ?? null,
    });
    return userData;
  } catch (error) {
    // Expected outcomes (empty submit → 400, wrong password → 401) land here;
    // LoginScreen surfaces them in the form. Not errors worth console.error noise.
    console.debug(i18n.t('userService.errorDuringLogin'), error);
    throw error;
  }
};

// Manager unlock for tap-to-login (USER_LIST/USER_LIST_PIN tenants): an
// OWNER/ADMIN password login. The returned token must stay in React state —
// the caller NEVER persists it (deliberately no updatePersistedState here).
export const unlock = async (username: string, password: string): Promise<string> => {
  const response = await fetch(apiUrl('/api/users/unlock'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...tenantSlugHeaders() },
    credentials: 'include',
    body: JSON.stringify({ username, password })
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw loginError(response, errorData.error || i18n.t('api.httpError', { status: response.status }));
  }
  return (await response.json()).token;
};

// Staff list for tap-to-login. Requires the manager-unlock Bearer token —
// the endpoint is authenticated (same-tenant token) since 2026-11-26.
export const getStaffList = async (token: string): Promise<Array<{ id: string; name: string; role: string }>> => {
  const response = await fetch(apiUrl('/api/users/staff-list'), {
    headers: { Authorization: `Bearer ${token}`, ...tenantSlugHeaders() },
    credentials: 'include'
  });
  if (!response.ok) return [];
  return response.json();
};

// Self-service password reset (pre-auth, tenant-scoped by slug header —
// same envelope as login/unlock; no auth token storage changes).
export const requestPasswordReset = async (username: string): Promise<{ ok: boolean }> => {
  const response = await fetch(apiUrl('/api/users/password/forgot'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...tenantSlugHeaders() },
    credentials: 'include',
    body: JSON.stringify({ username }),
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw loginError(response, errorData.error || i18n.t('api.httpError', { status: response.status }));
  }
  return response.json();
};

export const resetPassword = async (username: string, token: string, newPassword: string): Promise<{ ok: boolean }> => {
  const response = await fetch(apiUrl('/api/users/password/reset'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...tenantSlugHeaders() },
    credentials: 'include',
    body: JSON.stringify({ username, token, newPassword }),
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw loginError(response, errorData.error || i18n.t('api.httpError', { status: response.status }));
  }
  return response.json();
};

const APEX_DOMAIN = 'assopos.cloud';

// True when no tenant can ever resolve from this host: the bare cloud apex
// (assopos.cloud or its www/app/api aliases), or an IPv4 literal. On the apex
// /api/tenant-info always 404s ("Unknown tenant") and would log a console
// error on every fresh load; on a raw IP (e.g. http://192.168.1.83 staging)
// it 404s the same way — no tenant can ever be derived from a bare IP — so
// the caller skips the fetch and treats the machine as unbound. Mirrors the
// backend's apex rule in services/tenantContext.resolveSlugFromHost (labels
// < 3, no <slug>.localhost exception here since localhost is never the apex).
// ponytail: hardcodes the default suffix; a backend TENANT_DOMAIN_SUFFIX
// override won't be mirrored — extend this when one exists.
export const isApexHost = (hostname: string = window.location.hostname): boolean => {
  const h = hostname.toLowerCase();
  if (h === APEX_DOMAIN) return true;
  // IPv4 literal (e.g. raw-IP staging like http://192.168.1.83): no tenant can
  // resolve from a bare IP, so skip the probe instead of letting it 404.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  const labels = h.split('.');
  return labels.length === 3 && ['www', 'app', 'api'].includes(labels[0]) && h.endsWith(`.${APEX_DOMAIN}`);
};

// Pre-auth tenant info: staffLoginMode drives which login form to render.
export const getTenantInfo = async (): Promise<{ slug?: string; name?: string; staffLoginMode?: string }> => {
  // Bare apex: no tenant to resolve, the endpoint 404s by design — treat as
  // unbound without the console noise.
  if (isApexHost()) return {};
  try {
    const response = await fetch(apiUrl('/api/tenant-info'), {
      headers: tenantSlugHeaders(),
      credentials: 'include'
    });
    if (!response.ok) return {};
    return response.json();
  } catch {
    return {};
  }
};

// Second factor: exchange the pending 2FA token + authenticator code for a session.
export const loginTotp = async (pendingToken: string, code: string): Promise<User> => {
  try {
    const response = await fetch(apiUrl('/api/users/login/totp'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...tenantSlugHeaders() },
      credentials: 'include',
      body: JSON.stringify({ pendingToken, code })
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw loginError(response, errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    const userData = normalizeUser(await response.json());
    updatePersistedState({
      currentUser: userData,
      authToken: (userData as any).token ?? null,
      tenantSlug: (userData as any).tenantSlug ?? null,
      tenantName: (userData as any).tenantName ?? null,
      tenantAccessUntil: (userData as any).tenantAccessUntil ?? null,
    });
    return userData;
  } catch (error) {
    // Same as login(): 401 on a wrong TOTP code is an expected outcome the
    // form already displays — keep it out of console.error.
    console.debug(i18n.t('userService.errorDuringLogin'), error);
    throw error;
  }
};

// Logout function to clear user data from localStorage
export const logout = async (): Promise<void> => {
  // Revoke the token server-side (JWT blacklist) before clearing local state.
  // Network/backend failure must never block the local logout.
  try {
    await fetch(apiUrl('/api/users/auth/logout'), {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
  } catch (error) {
    console.warn('Server-side token revocation failed, logging out locally anyway:', error);
  } finally {
    // Clear user + token from the persisted-state envelope (till binding and
    // other fields are preserved)
    updatePersistedState({ currentUser: null, authToken: null });
    console.log(i18n.t('userService.userLoggedOut'));
  }
};