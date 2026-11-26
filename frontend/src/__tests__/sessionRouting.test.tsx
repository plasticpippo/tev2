import { describe, it, expect, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { SessionProvider, useSessionContext } from '../../contexts/SessionContext';
import { PERSISTED_STATE_KEY } from '../../utils/persistState';

// L3: a fresh admin login (via till setup) must land in the POS, not the Admin
// Panel; the persisted "#/..." admin-route restore must keep working.
let latest: ReturnType<typeof useSessionContext> | undefined;
const Probe = () => {
  latest = useSessionContext();
  return null;
};

const renderSession = () =>
  render(<SessionProvider><Probe /></SessionProvider>);

describe('post-login routing', () => {
  beforeEach(() => {
    localStorage.clear();
    window.location.hash = '';
  });

  it('till selection does NOT open the Admin Panel', async () => {
    renderSession();
    await act(async () => { latest!.handleTillSelect(3); });
    expect(latest!.assignedTillId).toBe(3);
    expect(latest!.isAdminPanelOpen).toBe(false);
  });

  it('boot with an admin-route hash still restores the Admin Panel', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
      v: 1,
      currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'A', username: 'a', role: 'Admin' },
      authToken: 'tok', assignedTillId: 3, assignedTillName: 'Bar 1',
      fullscreenPreference: false, recentCustomerIds: [], tenantSlug: null, tenantName: null,
    }));
    window.location.hash = '#/products';
    renderSession();
    expect(latest!.isAdminPanelOpen).toBe(true);
  });

  it('boot without a hash starts in the POS', () => {
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({
      v: 1,
      currentUser: { id: '11111111-1111-4111-8111-111111111111', name: 'A', username: 'a', role: 'Admin' },
      authToken: 'tok', assignedTillId: 3, assignedTillName: 'Bar 1',
      fullscreenPreference: false, recentCustomerIds: [], tenantSlug: null, tenantName: null,
    }));
    renderSession();
    expect(latest!.isAdminPanelOpen).toBe(false);
  });
});
