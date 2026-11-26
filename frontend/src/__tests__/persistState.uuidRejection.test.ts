import { describe, it, expect, beforeEach } from 'vitest';
import {
  PERSISTED_STATE_KEY,
  loadPersistedState,
} from '../../utils/persistState';

// Contract CONTRACT-uuid-public-ids §2/§7: user ids on the wire became UUID
// strings. A pre-deploy envelope carrying a numeric user id must be REJECTED
// (currentUser dropped) so the user is forced to re-login — no migration shim.
describe('persistState rejects legacy numeric-id envelopes', () => {
  beforeEach(() => localStorage.clear());

  it('drops currentUser when its id is a number (forces re-login)', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
      v: 1,
      currentUser: { id: 1, name: 'A', username: 'a', role: 'Admin', token: 'tok' },
      authToken: 'tok',
      assignedTillId: 3,
      assignedTillName: 'Bar 1',
      fullscreenPreference: false,
      recentCustomerIds: [7],
      tenantSlug: 'demo',
      tenantName: 'Demo',
    }));
    const state = loadPersistedState();
    expect(state.currentUser).toBeNull();
    // The rest of the envelope survives: only the stale session is discarded.
    expect(state.assignedTillId).toBe(3);
    expect(state.assignedTillName).toBe('Bar 1');
    expect(state.recentCustomerIds).toEqual([7]);
  });

  it('accepts a string-id (publicId) envelope', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
      v: 1,
      currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'A', username: 'a', role: 'Admin' },
      authToken: 'tok',
    }));
    expect(loadPersistedState().currentUser?.id).toBe('11111111-1111-4111-8111-111111111111');
  });
});
