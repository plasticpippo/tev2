import { describe, it, expect, beforeEach } from 'vitest';
import {
  PERSISTED_STATE_KEY,
  loadPersistedState,
  savePersistedState,
} from '../../utils/persistState';

// CONTRACT-device-registry §FE1: the envelope carries a client-generated
// deviceId (v2). Old v1 envelopes upgrade in place; corrupt ids regenerate.
const UUID_RE = /^[0-9a-fA-F-]{36}$/;
const DEVICE_ID = 'aaaaaaaa-1111-4aaa-8aaa-111111111111';

const baseEnvelope = () => ({
  currentUser: null,
  authToken: null,
  assignedTillId: 3,
  assignedTillName: 'Bar 1',
  fullscreenPreference: false,
  recentCustomerIds: [7],
  tenantSlug: 'demo',
  tenantName: 'Demo',
});

describe('persistState deviceId (envelope v2)', () => {
  beforeEach(() => localStorage.clear());

  it('generates a UUID on first load when the envelope has none, and persists it', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ v: 1, ...baseEnvelope() }));
    const state = loadPersistedState();
    expect(state.deviceId).toMatch(UUID_RE);
    // Upgraded in place: next load (or the backend) sees the same id.
    const stored = JSON.parse(localStorage.getItem(PERSISTED_STATE_KEY)!);
    expect(stored.deviceId).toBe(state.deviceId);
    expect(stored.v).toBe(2);
    // Everything else survived the upgrade.
    expect(state.assignedTillId).toBe(3);
    expect(state.tenantSlug).toBe('demo');
  });

  it('keeps a valid deviceId from a v2 envelope (roundtrip via savePersistedState)', () => {
    savePersistedState({ ...baseEnvelope(), deviceId: DEVICE_ID });
    expect(loadPersistedState().deviceId).toBe(DEVICE_ID);
    expect(loadPersistedState().deviceId).toBe(DEVICE_ID); // stable, not regenerated
  });

  it('regenerates a corrupt (non-UUID string) deviceId', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ v: 2, ...baseEnvelope(), deviceId: 'garbage' }));
    const state = loadPersistedState();
    expect(state.deviceId).toMatch(UUID_RE);
    expect(state.deviceId).not.toBe('garbage');
  });

  it('regenerates a non-string deviceId', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ v: 2, ...baseEnvelope(), deviceId: 42 }));
    expect(loadPersistedState().deviceId).toMatch(UUID_RE);
  });

  it('writes deviceId on a fresh (empty) storage too', () => {
    const state = loadPersistedState();
    expect(state.deviceId).toMatch(UUID_RE);
    expect(JSON.parse(localStorage.getItem(PERSISTED_STATE_KEY)!).deviceId).toBe(state.deviceId);
  });
});
