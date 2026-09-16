import { resolveSlugFromHost } from '../../services/tenantContext';

// Unit tests must run in cloud-mode semantics: TENANT_SLUG unset so the Host
// header path is exercised.
process.env.CLOUD_MODE = '1';
delete process.env.TENANT_SLUG;

describe('resolveSlugFromHost — host-suffix allowlist', () => {
  const SUFFIX = process.env.TENANT_DOMAIN_SUFFIX;

  afterEach(() => {
    process.env.TENANT_DOMAIN_SUFFIX = SUFFIX;
  });

  it('resolves <slug>.assopos.cloud (default suffix)', () => {
    delete process.env.TENANT_DOMAIN_SUFFIX;
    expect(resolveSlugFromHost('alpha.assopos.cloud')).toBe('alpha');
    expect(resolveSlugFromHost('alpha.assopos.cloud:8080')).toBe('alpha');
    expect(resolveSlugFromHost('Alpha.Assopos.Cloud')).toBe('alpha');
  });

  it('resolves under a custom TENANT_DOMAIN_SUFFIX (staging)', () => {
    process.env.TENANT_DOMAIN_SUFFIX = '.staging.assopos.cloud';
    expect(resolveSlugFromHost('alpha.staging.assopos.cloud')).toBe('alpha');
    // sibling path under the apex is NOT a tenant host when a custom suffix is set
    expect(resolveSlugFromHost('alpha.assopos.cloud')).toBeNull();
  });

  it('rejects attacker-controlled domains', () => {
    delete process.env.TENANT_DOMAIN_SUFFIX;
    expect(resolveSlugFromHost('alpha.evil.com')).toBeNull();
    expect(resolveSlugFromHost('alpha.assopos.cloud.evil.com')).toBeNull();
    expect(resolveSlugFromHost('evil.com')).toBeNull();
    // suffix must match at a dot boundary, not a string prefix
    expect(resolveSlugFromHost('alpha.xassopos.cloud')).toBeNull();
  });

  it('still accepts <slug>.localhost for dev', () => {
    expect(resolveSlugFromHost('alpha.localhost')).toBe('alpha');
  });

  it('control-plane names and bare hosts stay null', () => {
    expect(resolveSlugFromHost('www.assopos.cloud')).toBeNull();
    expect(resolveSlugFromHost('app.assopos.cloud')).toBeNull();
    expect(resolveSlugFromHost('api.assopos.cloud')).toBeNull();
    expect(resolveSlugFromHost('assopos.cloud')).toBeNull();
    expect(resolveSlugFromHost('192.168.1.83')).toBeNull();
    expect(resolveSlugFromHost(undefined)).toBeNull();
  });

  it('TENANT_SLUG env still wins (single-tenant mode)', () => {
    process.env.TENANT_SLUG = 'fixed';
    expect(resolveSlugFromHost('alpha.evil.com')).toBe('fixed');
    delete process.env.TENANT_SLUG;
  });
});
