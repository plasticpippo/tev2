import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getAuthHeaders } from '../../services/apiBase';
import { PERSISTED_STATE_KEY } from '../../utils/persistState';

// CONTRACT-device-registry §FE2: authenticated requests carry the envelope's
// deviceId as X-Device-Id, next to the auth headers.
const DEVICE_ID = 'bbbbbbbb-2222-4bbb-8bbb-222222222222';

// Valid-for-a-while JWT-shaped token (isTokenExpired only reads payload.exp).
const exp = Math.floor(Date.now() / 1000) + 3600;
const fakeToken = `h.${btoa(JSON.stringify({ exp }))}.s`;

const seedEnvelope = (deviceId: string | null) => {
  localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
    v: 2,
    currentUser: null,
    authToken: fakeToken,
    assignedTillId: null,
    assignedTillName: null,
    fullscreenPreference: false,
    recentCustomerIds: [],
    tenantSlug: null,
    tenantName: null,
    deviceId,
  }));
};

describe('getAuthHeaders carries X-Device-Id', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('attaches the envelope deviceId', () => {
    seedEnvelope(DEVICE_ID);
    expect(getAuthHeaders()['X-Device-Id']).toBe(DEVICE_ID);
    expect(getAuthHeaders()['Authorization']).toBe(`Bearer ${fakeToken}`);
  });

  it('generates + sends one when the envelope lacks it (fresh install)', () => {
    seedEnvelope(null);
    const headers = getAuthHeaders();
    expect(headers['X-Device-Id']).toMatch(/^[0-9a-fA-F-]{36}$/);
    // Generated id was upgraded into the envelope in place.
    expect(JSON.parse(localStorage.getItem(PERSISTED_STATE_KEY)!).deviceId)
      .toBe(headers['X-Device-Id']);
  });
});
