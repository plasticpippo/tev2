import { isTenantBlocked } from '../../services/tenantService';

// Pure decision function — no DB, no env setup needed.
describe('isTenantBlocked — DISABLED + accessUntil expiry', () => {
  const now = new Date('2026-10-26T12:00:00.000Z');
  const active = (accessUntil: Date | null) => ({ status: 'ACTIVE', accessUntil });

  it('active tenant without expiry is allowed', () => {
    expect(isTenantBlocked(active(null), now)).toBe(false);
  });

  it('active tenant with future accessUntil is allowed', () => {
    expect(isTenantBlocked(active(new Date('2026-11-01T00:00:00.000Z')), now)).toBe(false);
  });

  it('active tenant with past accessUntil is blocked', () => {
    expect(isTenantBlocked(active(new Date('2026-10-26T11:59:59.999Z')), now)).toBe(true);
  });

  it('accessUntil exactly at now is blocked (boundary is inclusive)', () => {
    expect(isTenantBlocked(active(new Date('2026-10-26T12:00:00.000Z')), now)).toBe(true);
  });

  it('DISABLED tenant is blocked regardless of accessUntil', () => {
    expect(isTenantBlocked({ status: 'DISABLED', accessUntil: null }, now)).toBe(true);
    expect(isTenantBlocked({ status: 'DISABLED', accessUntil: new Date('2999-01-01T00:00:00.000Z') }, now)).toBe(true);
  });

  it('ARCHIVED tenant is blocked regardless of accessUntil (masked 404 parity)', () => {
    expect(isTenantBlocked({ status: 'ARCHIVED', accessUntil: null }, now)).toBe(true);
    expect(isTenantBlocked({ status: 'ARCHIVED', accessUntil: new Date('2999-01-01T00:00:00.000Z') }, now)).toBe(true);
  });

  it('missing tenant is blocked (fail closed)', () => {
    expect(isTenantBlocked(null, now)).toBe(true);
  });
});
