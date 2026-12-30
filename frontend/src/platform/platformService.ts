// The fetch wrapper uses RELATIVE paths only (see platformFetch): no apiBase
// import — its absolute base would fight the admin host's CSP.

// Platform admin token lives under its own key — NEVER inside the
// 'assopos:state' envelope used by the tenant POS app.
const TOKEN_KEY = 'assopos:platform';

export const getToken = (): string | null => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string): void => localStorage.setItem(TOKEN_KEY, token);
export const clearToken = (): void => localStorage.removeItem(TOKEN_KEY);

// Set by App so an expired token mid-session flips back to the login gate.
let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null): void => {
  onUnauthorized = fn;
};

// Thin fetch wrapper: adds the Bearer token, deliberately does NOT reuse
// makeApiRequest (it would merge x-tenant-slug + CSRF headers meant for the POS app).
export const platformFetch = async (path: string, options: RequestInit = {}): Promise<any> => {
  const token = getToken();
  // Relative path only: the console runs on the admin origin whose nginx CSP
  // is connect-src 'self' — an absolute POS-origin URL would be blocked in
  // every real cloud deployment. The admin host already proxies /api/.
  // 10s timeout so a hung request can't wedge the console (native
  // AbortSignal.timeout needs Chrome 103+; older browsers keep no timeout).
  const signal = options.signal ??
    (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(10_000) : undefined);
  const response = await fetch(path, {
    ...options,
    signal,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    // 401 — token rejected. A 404 carrying the app-wide statusCode field means
    // an unauthenticated request to a registered platform route (the backend
    // masks these as 404 so route discovery is impossible): same
    // session-expired handling. Business 404s return {error} only, no
    // statusCode. Never string-match the body: the backend localizes it per
    // Accept-Language.
    const isStaleSession =
      response.status === 401 ||
      (response.status === 404 && data.statusCode === 404);
    if (isStaleSession) {
      clearToken();
      onUnauthorized?.();
      throw new Error('unauthorized');
    }
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  if (response.status === 204) return null;
  return response.json();
};

// --- Types (API contract) ---
export interface PlatformAdmin {
  /** Public UUID (publicId) */
  id: string;
  username: string;
  name: string;
  email: string;
}

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  status: 'ACTIVE' | 'DISABLED' | 'ARCHIVED';
  createdAt: string;
  accessUntil: string | null;
  /** Set when the tenant is ARCHIVED (offboarding anchor). */
  archivedAt: string | null;
  staffCount: number;
  lastUsedAt: string | null;
  admins: PlatformAdmin[];
}

export interface NewTenantInput {
  name: string;
  slug: string;
  timezone?: string;
  adminUsername: string;
  adminPassword: string;
  adminEmail?: string;
  accessDays?: number;
}

// --- API functions ---
export const platformLogin = async (email: string, password: string): Promise<string> => {
  const data = await platformFetch('/api/platform/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return data.token;
};

export const listTenants = async (): Promise<Tenant[]> => {
  const data = await platformFetch('/api/platform/tenants');
  return data.tenants;
};

export interface AuditEntry {
  id: number;
  action: string;
  /** Tenant publicId (UUID string) */
  tenantId: string | null;
  tenantName: string | null;
  detail: string | null;
  createdAt: string;
}

export const listAudit = async (limit = 50): Promise<AuditEntry[]> =>
  (await platformFetch(`/api/platform/audit?limit=${limit}`)).entries;

export const createTenant = (input: NewTenantInput): Promise<any> =>
  platformFetch('/api/platform/tenants', { method: 'POST', body: JSON.stringify(input) });

export const setTenantStatus = (id: string, status: 'ACTIVE' | 'DISABLED'): Promise<any> =>
  platformFetch(`/api/platform/tenants/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });

export const setAccessUntil = (id: string, accessUntil: string | null): Promise<any> =>
  platformFetch(`/api/platform/tenants/${id}`, { method: 'PATCH', body: JSON.stringify({ accessUntil }) });

export const resetAdminPassword = (tenantId: string, userId: string, newPassword: string): Promise<any> =>
  platformFetch(`/api/platform/tenants/${tenantId}/admins/${userId}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ newPassword }),
  });

// Archive = export-first offboarding (the backend refuses PATCH to ARCHIVED):
// returns { tenant, export, filename } — the operator stores the export doc.
export const archiveTenant = (id: string): Promise<{ tenant: Tenant; export: Record<string, unknown>; filename: string }> =>
  platformFetch(`/api/platform/tenants/${id}/archive`, { method: 'POST' });

// Reactivation is the sanctioned PATCH out of ARCHIVED (clears archivedAt).
export const reactivateTenant = (id: string): Promise<any> =>
  platformFetch(`/api/platform/tenants/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'ACTIVE' }) });

export interface ErasureEntry {
  id: number;
  scope: 'TENANT' | 'USER' | 'CUSTOMER';
  /** Tenant publicId (UUID string) or null. */
  tenantId: string | null;
  /** Pseudonymous ref only — never a name/email. */
  pseudonymousRef: string;
  erasedAt: string;
  performedBy: string;
  details: string | null;
}

export const listErasureLog = async (limit = 50): Promise<ErasureEntry[]> =>
  (await platformFetch(`/api/platform/erasure-log?limit=${limit}`)).entries;
