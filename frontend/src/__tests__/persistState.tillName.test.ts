import { describe, it, expect, beforeEach } from 'vitest';
import {
  PERSISTED_STATE_KEY,
  loadPersistedState,
  savePersistedState,
  updatePersistedState,
} from '../../utils/persistState';

// L2: the till NAME must survive logout + fresh launch, because the tills list
// needs an authenticated fetch the login screen doesn't have.
describe('persisted till name', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips through the envelope', () => {
    savePersistedState({
      currentUser: null, authToken: null, assignedTillId: 3, assignedTillName: 'Bar 1',
      fullscreenPreference: false, recentCustomerIds: [], tenantSlug: null, tenantName: null,
    });
    expect(loadPersistedState().assignedTillName).toBe('Bar 1');
  });

  it('survives a logout-style patch (user + token cleared, till kept)', () => {
    savePersistedState({
      currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'A', username: 'a', role: 'Admin' } as any,
      authToken: 'tok', assignedTillId: 3, assignedTillName: 'Bar 1',
      fullscreenPreference: false, recentCustomerIds: [], tenantSlug: null, tenantName: null,
    });
    updatePersistedState({ currentUser: null, authToken: null });
    const state = loadPersistedState();
    expect(state.currentUser).toBeNull();
    expect(state.assignedTillId).toBe(3);
    expect(state.assignedTillName).toBe('Bar 1');
  });

  it('falls back to null on corrupt/non-string values (old envelopes)', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ v: 1, assignedTillId: 3, assignedTillName: 42 }));
    expect(loadPersistedState().assignedTillName).toBeNull();
    expect(loadPersistedState().assignedTillId).toBe(3);
  });
});
