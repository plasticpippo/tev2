import { describe, it, expect, beforeEach } from 'vitest';
import {
  PERSISTED_STATE_KEY,
  loadPersistedState,
} from '../../utils/persistState';

// Contract (expiry warnings): tenantAccessUntil is an OPTIONAL envelope field.
// Envelopes persisted before the field existed must still validate (field
// defaults to null) — a refresh after deploy must not log anyone out.
describe('persistState tolerates envelopes without tenantAccessUntil', () => {
  beforeEach(() => localStorage.clear());

  it('old envelope without the field → validates, field is null', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
      v: 1,
      currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'A', username: 'a', role: 'Admin' },
      authToken: 'tok',
      assignedTillId: null,
      assignedTillName: null,
      fullscreenPreference: false,
      recentCustomerIds: [],
      tenantSlug: 'demo',
      tenantName: 'Demo',
    }));
    const state = loadPersistedState();
    expect(state.currentUser?.id).toBe('11111111-1111-4111-8111-111111111111');
    expect(state.tenantSlug).toBe('demo');
    expect(state.tenantName).toBe('Demo');
    expect(state.tenantAccessUntil).toBeNull();
  });

  it('new envelope with the field → ISO string preserved', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
      v: 1,
      currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'A', username: 'a', role: 'Admin' },
      authToken: 'tok',
      tenantAccessUntil: '2027-01-20T00:00:00.000Z',
    }));
    expect(loadPersistedState().tenantAccessUntil).toBe('2027-01-20T00:00:00.000Z');
  });

  it('corrupt (non-string) field value → falls back to null', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
      v: 1,
      currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'A', username: 'a', role: 'Admin' },
      authToken: 'tok',
      tenantAccessUntil: 42,
    }));
    expect(loadPersistedState().tenantAccessUntil).toBeNull();
  });
});
