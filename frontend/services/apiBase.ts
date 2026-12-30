import type { OrderItem } from '@shared/types';
import { HTTP_ERROR_MESSAGES, CUSTOM_ERROR_MESSAGES } from '../utils/errorMessages';
import { loadPersistedState, updatePersistedState } from '../utils/persistState';
import i18n from '../src/i18n';

// Define OrderSession interface for frontend
export interface OrderSession {
  id: string;
  userId: number;
 items: OrderItem[];
  status: 'active' | 'pending_logout' | 'completed';
  createdAt: string;
  updatedAt: string;
  logoutTime: string | null;
}

// Define DailyClosing interface
export interface DailyClosing {
  id: number;
  createdAt: string;
 closedAt: string;
  summary: {
    transactions: number;
    totalSales?: number;
    netSales?: number;
    grossSales?: number;
    totalDiscounts?: number;
    totalTax: number;
    totalTips: number;
    paymentMethods: Record<string, { count: number; total: number }>;
    tills: Record<string, { transactions: number; total: number }>;
  };
 userId: number;
 userName: string;
}


// Request deduplication cache
const requestCache = new Map<string, Promise<any>>();

// --- API BASE URL HELPER ---
const getApiBaseUrl = (): string => {
  // In development, use the VITE_API_URL from .env
  if ((import.meta as any).env.DEV) {
     return (import.meta as any).env.VITE_API_URL || 'http://localhost:3001';
   }
   // In production, use the current hostname and port
   // The nginx proxy at port 80 handles both frontend and API requests
   const protocol = window.location.protocol;
   const hostname = window.location.hostname;
   const port = window.location.port || (protocol === 'https:' ? '443' : '80');
   return `${protocol}//${hostname}:${port}`;
};

export const API_BASE_URL = getApiBaseUrl();

// Helper function to construct full API URLs
export const apiUrl = (path: string): string => {
  // Remove leading slash if present to avoid double slashes
 const cleanPath = path.startsWith('/') ? path.slice(1) : path;
  return `${API_BASE_URL}/${cleanPath}`;
};

// Helper function to decode a JWT's exp claim as epoch ms (null if invalid).
const decodeJwtExpMs = (token: string): number | null => {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch (_e) {
    return null;
  }
};

// Helper function to decode JWT token to check if it's expired
const isTokenExpired = (token: string): boolean => {
  const exp = decodeJwtExpMs(token);
  // If we can't decode the token, assume it's invalid/expired
  return exp === null || exp < Date.now();
};

// Usable for OFFLINE work: not expired and not expiring within bufferMs
// (contract: 30-min default buffer). Read-only check — never wipes/redirects.
export const isTokenUsable = (token: string, bufferMs: number = 30 * 60 * 1000): boolean => {
  const exp = decodeJwtExpMs(token);
  return exp !== null && exp - Date.now() > bufferMs;
};

// CSRF token cookie name (must match backend)
const CSRF_COOKIE_NAME = 'XSRF-TOKEN-READ';
const CSRF_HEADER_NAME = 'x-csrf-token';

// Helper function to get CSRF token from cookie
export const getCsrfToken = (): string | null => {
  const cookies = document.cookie.split(';');
  for (const cookie of cookies) {
    const [name, value] = cookie.trim().split('=');
    if (name === CSRF_COOKIE_NAME) {
      return decodeURIComponent(value);
    }
  }
  return null;
};

// Machine binding header (apex-domain cloud): sent on every request when the
// device is bound to a company; the backend resolves the tenant from it.
// Single-tenant/self-hosted: null → header omitted, nothing changes.
export const tenantSlugHeaders = (): Record<string, string> => {
  const slug = loadPersistedState().tenantSlug;
  return slug ? { 'X-Tenant-Slug': slug } : {};
};

// Helper function to get headers with credentials
export const getAuthHeaders = (includeContentType: boolean = true): Record<string, string> => {
  const persisted = loadPersistedState();
  let token = persisted.authToken;

  // Check if token exists and is expired. While the device is OFFLINE the
  // wipe+redirect is suppressed (contract §8): an expired token mid-outage
  // must not kick the cashier off the till; the offline gate blocks new
  // offline sales instead and the queue is preserved.
  if (token && isTokenExpired(token) && navigator.onLine !== false) {
    console.log(i18n.t('api.tokenExpired'));
    updatePersistedState({ authToken: null, currentUser: null });
    token = null;

    // Redirect to login if on a protected route
    if (window.location.pathname !== '/' && window.location.pathname !== '/login') {
      window.location.href = '/';
    }
  }

  const headers: Record<string, string> = {};

  // Device registry id (client-generated UUID from the envelope): lets the
  // backend auto-register/track this installation and enforce a ban. Omitted
  // until generated (first load) — old builds without it are unaffected.
  if (persisted.deviceId) {
    headers['X-Device-Id'] = persisted.deviceId;
  }

  // Only set Content-Type for JSON requests (not for FormData uploads)
  if (includeContentType) {
    headers['Content-Type'] = 'application/json';
  }

  // Bug 032: backend picks the response language from Accept-Language
  if (i18n.language) {
    headers['Accept-Language'] = i18n.language;
  }

  // Get token from localStorage - try both token and currentUser formats
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  } else {
    // Fallback: check if currentUser contains a token
    if (persisted.currentUser?.token) {
      // Check if this token is also expired (same offline suppression as above)
      if (isTokenExpired(persisted.currentUser.token) && navigator.onLine !== false) {
        updatePersistedState({ authToken: null, currentUser: null });

        // Redirect to login if on a protected route
        if (window.location.pathname !== '/' && window.location.pathname !== '/login') {
          window.location.href = '/';
        }
      } else {
        headers['Authorization'] = `Bearer ${persisted.currentUser.token}`;
      }
    }
  }

  // Add CSRF token for state-changing requests
  const csrfToken = getCsrfToken();
  if (csrfToken) {
    headers[CSRF_HEADER_NAME] = csrfToken;
  }

  Object.assign(headers, tenantSlugHeaders());

  return headers;
};

// Helper function to check if authentication token is available
export const isAuthTokenReady = (): boolean => {
  const persisted = loadPersistedState();
  return !!persisted.authToken || !!persisted.currentUser?.token;
};
export let subscribers: (() => void)[] = [];

export const subscribeToUpdates = (callback: () => void): (() => void) => {
  subscribers.push(callback);
  return () => {
    subscribers = subscribers.filter(sub => sub !== callback);
  };
};

export const clearAllSubscribers = (): void => {
  console.log(i18n.t('api.clearingSubscribers'));
  subscribers = [];
};

export const notifyUpdates = () => {
  console.log(i18n.t('api.notifyingSubscribers'));
  subscribers.forEach(callback => callback());
};

// --- API FUNCTIONS ---

// Timeout duration in milliseconds (10 seconds)
export const API_TIMEOUT_MS = 10000;

// Helper function for making API requests with deduplication and timeout
export const makeApiRequest = async (url: string, options?: RequestInit, cacheKey?: string): Promise<any> => {
  // If a cache key is provided, check if we have a pending request
  if (cacheKey && requestCache.has(cacheKey)) {
    return requestCache.get(cacheKey);
  }

  // Create an AbortController for timeout handling
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, API_TIMEOUT_MS);

  // Abort the fetch controller when the caller's own signal fires, so caller
  // cancellation (e.g. rapid category switch) actually cancels the request.
  if (options?.signal) {
    options.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  // Merge the abort signal with any existing options
  const fetchOptions: RequestInit = {
    ...options,
    credentials: 'include',
    headers: {
      ...getAuthHeaders(),
      ...options?.headers,
    },
    signal: controller.signal,
  };

  const requestPromise = fetch(url, fetchOptions)
    .then(async response => {
      clearTimeout(timeoutId);
      
      // Handle 401 Unauthorized (invalid or expired token)
      if (response.status === 401) {
        // Only a genuine API 401 (JSON API response or an /api/ path) may
        // wipe auth: a captive-portal/misdirected-proxy 401 mid-service
        // would log the kiosk out while the offline queue holds unsent
        // sales (audit 055).
        const fromApi = (response.headers.get('content-type') ?? '').includes('application/json')
          || new URL(url).pathname.startsWith('/api/');
        if (!fromApi) {
          throw new Error(i18n.t('api.httpError', { status: 401 }));
        }

        console.log(i18n.t('api.tokenExpiredInvalid'));

        // Clear authentication data
        updatePersistedState({ authToken: null, currentUser: null });

        // Redirect to login
        window.location.href = '/';
        throw new Error(i18n.t('api.invalidToken'));
      }

      // Handle 403 Forbidden (CSRF failure, authorization issues)
      if (response.status === 403) {
        const errorData = await response.json().catch(() => ({}));

        throw new Error(errorData.error || i18n.t('api.invalidToken'));
      }
      
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));

        // Extract path from URL for custom error messages
        const urlObj = new URL(url);
        const path = urlObj.pathname;

        // Check for custom error message based on path and status
        const customMessage = CUSTOM_ERROR_MESSAGES[path]?.[response.status];
        const defaultHttpMessage = HTTP_ERROR_MESSAGES[response.status];
        const serverMessage = errorData.error;

        // Build error message in order of preference: custom -> server -> default HTTP message
        const errorMessage = customMessage || serverMessage || defaultHttpMessage || i18n.t('api.httpError', { status: response.status });

        throw new Error(errorMessage);
      }
      // Handle 204 No Content responses - they have no body to parse
      if (response.status === 204) {
        return null;
      }
      return await response.json();
    })
    .catch(error => {
      clearTimeout(timeoutId);
      // AbortError: timeout (we fired it) vs caller cancellation (signal)
      if (error instanceof Error && error.name === 'AbortError') {
        if (timedOut) {
          throw new Error(i18n.t('api.requestTimeout') as string);
        }
        // Caller cancelled - preserve the original AbortError
        throw error;
      }
      console.error(i18n.t('api.requestError', { url }), error);
      // If it's already an Error object, just rethrow it
      if (error instanceof Error) {
        throw error;
      }
      // Otherwise, wrap it in an Error object
      throw new Error(error.message || i18n.t('api.unexpectedError') as string);
    })
    .finally(() => {
      // Clean up the cache when the request completes
      if (cacheKey) {
        requestCache.delete(cacheKey);
      }
    });

  // Store the promise in the cache if a cache key was provided
  if (cacheKey) {
    requestCache.set(cacheKey, requestPromise);
  }

  return requestPromise;
};