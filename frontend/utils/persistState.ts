// Single-key localStorage persistence with a versioned, validated envelope.
// Replaces the ad-hoc keys ('currentUser', 'authToken', 'assignedTillId',
// 'pos_fullscreen_preference', 'recentCustomerIds'). All values live in one
// JSON object under PERSISTED_STATE_KEY as { v: 1, ...state }; on load every
// field is validated and anything corrupt falls back to fresh state.
import type { User } from '@shared/types';
import { generateUUIDv4 } from './idempotency';

// The login response embeds the JWT in the user object (not part of the
// shared User shape).
type StoredUser = User & { token?: string };

export const PERSISTED_STATE_KEY = 'assopos:state';

// Legacy ad-hoc keys, migrated once on first load and then removed.
const LEGACY_KEYS = [
  'currentUser',
  'authToken',
  'assignedTillId',
  'pos_fullscreen_preference',
  'recentCustomerIds',
] as const;

export interface PersistedState {
  v: 2;
  currentUser: StoredUser | null;
  authToken: string | null;
  assignedTillId: number | null;
  // Name of the bound till, snapshotted when the tills list is known. The
  // tills list needs an authenticated fetch, so on a fresh launch (login
  // screen after logout) the name must come from the envelope.
  assignedTillName: string | null;
  fullscreenPreference: boolean;
  recentCustomerIds: number[];
  // Machine binding (apex-domain cloud): which company this device belongs to.
  // Set from the login response; cleared by "switch company" on the login
  // screen. In single-tenant/self-hosted these stay null and nothing changes.
  tenantSlug: string | null;
  tenantName: string | null;
  // Tenant access-window close date (ISO) from the login response — drives the
  // owner's amber expiry banner. Null = no window / old envelope without it.
  tenantAccessUntil: string | null;
  // Client-generated UUID identifying this installation to the backend's
  // device registry (sent as X-Device-Id). Not a secret, not a credential.
  // Generated on first load when absent; old envelopes upgrade in place.
  deviceId: string | null;
}

// Same 36-char shape the backend's isPublicId guard uses — anything else is
// corrupt and gets regenerated.
const DEVICE_ID_RE = /^[0-9a-fA-F-]{36}$/;

function newDeviceId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : generateUUIDv4();
}

function freshState(): PersistedState {
  return {
    v: 2,
    currentUser: null,
    authToken: null,
    assignedTillId: null,
    assignedTillName: null,
    fullscreenPreference: false,
    recentCustomerIds: [],
    tenantSlug: null,
    tenantName: null,
    tenantAccessUntil: null,
    deviceId: null,
  };
}

// Field-by-field validation: unknown fields are dropped (we only pick known
// ones) and corrupt values fall back to their defaults.
function validate(raw: unknown): PersistedState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;

  let currentUser: StoredUser | null = null;
  if (o.currentUser && typeof o.currentUser === 'object' && !Array.isArray(o.currentUser)) {
    const u = o.currentUser as Record<string, unknown>;
    // String id (publicId UUID) only: old numeric-id envelopes are rejected so
    // the user is forced to re-login (session ids changed at the UUID deploy).
    if (typeof u.id === 'string' && typeof u.name === 'string' &&
        typeof u.username === 'string' && typeof u.role === 'string') {
      currentUser = o.currentUser as StoredUser;
      // Stale envelopes predate role normalization: heal raw DB 'ADMIN' to the
      // frontend's expected 'Admin' spelling on load.
      if ((currentUser.role as string) === 'ADMIN') currentUser = { ...currentUser, role: 'Admin' };
    }
  }

  let recentCustomerIds: number[] = [];
  if (Array.isArray(o.recentCustomerIds)) {
    recentCustomerIds = o.recentCustomerIds.filter((id): id is number => typeof id === 'number');
  }

  return {
    v: 2,
    currentUser,
    authToken: typeof o.authToken === 'string' ? o.authToken : null,
    assignedTillId: typeof o.assignedTillId === 'number' ? o.assignedTillId : null,
    assignedTillName: typeof o.assignedTillName === 'string' ? o.assignedTillName : null,
    fullscreenPreference: o.fullscreenPreference === true,
    recentCustomerIds,
    tenantSlug: typeof o.tenantSlug === 'string' ? o.tenantSlug : null,
    tenantName: typeof o.tenantName === 'string' ? o.tenantName : null,
    // Optional: envelopes persisted before this field existed stay valid.
    tenantAccessUntil: typeof o.tenantAccessUntil === 'string' ? o.tenantAccessUntil : null,
    // Envelopes without deviceId (v1) upgrade in place on next write; corrupt
    // values fall back to null → regenerated on load.
    deviceId: typeof o.deviceId === 'string' && DEVICE_ID_RE.test(o.deviceId) ? o.deviceId : null,
  };
}

// Map a legacy key's raw value onto its slot in the new envelope.
function legacyToState(key: string, value: string, state: Partial<PersistedState>): void {
  switch (key) {
    case 'currentUser': {
      try {
        const checked = validate({ currentUser: JSON.parse(value) });
        if (checked?.currentUser) state.currentUser = checked.currentUser;
      } catch { /* invalid JSON: ignore */ }
      break;
    }
    case 'authToken':
      if (value) state.authToken = value;
      break;
    case 'assignedTillId': {
      const n = parseInt(value, 10);
      if (!isNaN(n)) state.assignedTillId = n;
      break;
    }
    case 'pos_fullscreen_preference':
      state.fullscreenPreference = value === 'true';
      break;
    case 'recentCustomerIds':
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          state.recentCustomerIds = parsed.filter((id): id is number => typeof id === 'number');
        }
      } catch { /* invalid JSON: ignore */ }
      break;
  }
}

// Read + validate + migrate. Returns the validated state, or fresh state when
// nothing (valid) is stored. The legacy migration runs at most once per page
// load: legacy values are folded into the envelope only when the envelope has
// no valid data of its own.
export function loadPersistedState(): PersistedState {
  const state = loadValidatedState();
  // Device id is born here: first load without one generates it and upgrades
  // the stored envelope in place (best-effort — private mode just regenerates
  // per session). Stable afterwards, so the backend sees one device per install.
  if (!state.deviceId) {
    state.deviceId = newDeviceId();
    try {
      localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(state));
    } catch { /* storage unavailable: in-memory id for this session */ }
  }
  return state;
}

function loadValidatedState(): PersistedState {
  let migrated: Partial<PersistedState> = {};
  for (const key of LEGACY_KEYS) {
    try {
      const legacy = localStorage.getItem(key);
      if (legacy === null) continue;
      try { localStorage.removeItem(key); } catch { /* ignore */ }
      legacyToState(key, legacy, migrated);
    } catch { /* storage unavailable: ignore */ }
  }

  try {
    const stored = localStorage.getItem(PERSISTED_STATE_KEY);
    if (stored !== null) {
      return validate(JSON.parse(stored)) ?? freshState();
    }
  } catch { /* corrupt envelope: fall back to migrated legacy data */ }

  return Object.keys(migrated).length > 0
    ? { ...freshState(), ...migrated }
    : freshState();
}

// Read the raw envelope without the legacy migration (used to patch fields).
function readEnvelope(): PersistedState | null {
  try {
    const stored = localStorage.getItem(PERSISTED_STATE_KEY);
    if (stored === null) return null;
    return validate(JSON.parse(stored));
  } catch {
    return null;
  }
}

// Patch individual fields of the envelope (read-modify-write), preserving the
// fields not touched (e.g. clearing auth keeps the till binding).
export function updatePersistedState(patch: Partial<Omit<PersistedState, 'v'>>): void {
  const current = readEnvelope() ?? freshState();
  savePersistedState({ ...current, ...patch });
}

// Persist the given fields (whole-state envelope write).
export function savePersistedState(state: Omit<PersistedState, 'v'>): void {
  try {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ v: 2, ...state }));
  } catch { /* storage full/unavailable: persistence is best-effort */ }
}

// Cross-tab logout: localStorage 'storage' events fire in every OTHER tab
// when one tab wipes auth. Registered listeners get called so a POS tab
// resets its session immediately instead of failing request-by-request on
// stale auth (audit 055). Returns an unsubscribe function.
type SessionResetListener = () => void;
const sessionResetListeners = new Set<SessionResetListener>();
let storageListenerWired = false;

export function onCrossTabLogout(listener: SessionResetListener): () => void {
  if (typeof window !== 'undefined' && !storageListenerWired) {
    storageListenerWired = true;
    window.addEventListener('storage', (event: StorageEvent) => {
      if (event.key !== PERSISTED_STATE_KEY) return;
      let loggedOut = event.newValue === null; // full key removal
      if (!loggedOut && typeof event.newValue === 'string') {
        try {
          const next = JSON.parse(event.newValue) as { authToken?: string | null };
          loggedOut = next.authToken == null;
        } catch { /* malformed: ignore */ }
      }
      if (loggedOut) {
        sessionResetListeners.forEach(l => { l(); });
      }
    });
  }
  sessionResetListeners.add(listener);
  return () => { sessionResetListeners.delete(listener); };
}
