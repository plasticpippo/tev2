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

export const saveUser = async (user: Omit<User, 'id'> & { id?: number }): Promise<User> => {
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

export const deleteUser = async (userId: number): Promise<{ success: boolean; message?: string }> => {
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
// pin for PIN-based modes, listLogin for list modes. Owner email login ignores them.
export interface LoginOptions {
  mode?: 'PASSWORD' | 'PIN' | 'USER_LIST' | 'USER_LIST_PIN';
  pin?: string;
  listLogin?: boolean;
  userId?: number;
}

export const login = async (username: string, password: string, opts: LoginOptions = {}): Promise<User & { pending2fa?: boolean; pendingToken?: string }> => {
  try {
    const response = await fetch(apiUrl('/api/users/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...tenantSlugHeaders() },
      credentials: 'include',
      body: JSON.stringify({ username, password, ...opts })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      const err = new Error(errorMessage) as Error & { status?: number };
      err.status = response.status;
      throw err;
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
    });
    return userData;
  } catch (error) {
    console.error(i18n.t('userService.errorDuringLogin'), error);
    throw error;
  }
};

// Public (tenant-bound, no token) staff list for USER_LIST login mode.
export const getStaffList = async (): Promise<Array<{ id: number; name: string; role: string }>> => {
  const response = await fetch(apiUrl('/api/users/staff-list'), {
    headers: tenantSlugHeaders(),
    credentials: 'include'
  });
  if (!response.ok) return [];
  return response.json();
};

const APEX_DOMAIN = 'assopos.cloud';

// True on the bare cloud apex (no tenant subdomain): assopos.cloud itself or
// its www/app/api aliases. There /api/tenant-info always 404s ("Unknown
// tenant") and would log a console error on every fresh load — the caller
// skips the fetch and treats the machine as unbound. Mirrors the backend's
// apex rule in services/tenantContext.resolveSlugFromHost (labels < 3, no
// <slug>.localhost exception here since localhost is never the apex).
// ponytail: hardcodes the default suffix; a backend TENANT_DOMAIN_SUFFIX
// override won't be mirrored — extend this when one exists.
export const isApexHost = (hostname: string = window.location.hostname): boolean => {
  const h = hostname.toLowerCase();
  if (h === APEX_DOMAIN) return true;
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
      const err = new Error(errorData.error || i18n.t('api.httpError', { status: response.status })) as Error & { status?: number };
      err.status = response.status;
      throw err;
    }
    const userData = normalizeUser(await response.json());
    updatePersistedState({
      currentUser: userData,
      authToken: (userData as any).token ?? null,
      tenantSlug: (userData as any).tenantSlug ?? null,
      tenantName: (userData as any).tenantName ?? null,
    });
    return userData;
  } catch (error) {
    console.error(i18n.t('userService.errorDuringLogin'), error);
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