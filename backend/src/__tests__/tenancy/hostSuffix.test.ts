import { resolveSlugFromHost, isAdminHost } from '../../services/tenantContext';

// Unit tests must run in cloud-mode semantics: TENANT_SLUG unset so the Host
// header path is exercised.
process.env.CLOUD_MODE = '1';
delete process.env.TENANT_SLUG;

describe('resolveSlugFromHost — host-suffix allowlist', () => {
  const SUFFIX = process.env.TENANT_DOMAIN_SUFFIX;

  afterEach(() => {
    process.env.TENANT_DOMAIN_SUFFIX = SUFFIX;
  });

  it('resolves under a custom TENANT_DOMAIN_SUFFIX (staging)', () => {
    process.env.TENANT_DOMAIN_SUFFIX = '.staging.assopos.cloud';
    expect(resolveSlugFromHost('alpha.staging.assopos.cloud')).toBe('alpha');
    // sibling path under the apex is NOT a tenant host when a custom suffix is set
    expect(resolveSlugFromHost('alpha.assopos.cloud')).toBeNull();
  });

  it('unset suffix = single-domain mode: no host-based resolution', () => {
    delete process.env.TENANT_DOMAIN_SUFFIX;
    expect(resolveSlugFromHost('alpha.assopos.cloud')).toBeNull();
    expect(resolveSlugFromHost('alpha.staging.assopos.cloud')).toBeNull();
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
    expect(resolveSlugFromHost('admin.assopos.cloud')).toBeNull();
    expect(resolveSlugFromHost('admin.localhost')).toBeNull();
    expect(resolveSlugFromHost('assopos.cloud')).toBeNull();
    expect(resolveSlugFromHost('192.168.1.83')).toBeNull();
    expect(resolveSlugFromHost(undefined)).toBeNull();
  });

  describe('isAdminHost — platform control-plane host', () => {
    it('matches admin.localhost; default suffix host is false when suffix unset', () => {
      delete process.env.TENANT_DOMAIN_SUFFIX;
      expect(isAdminHost('admin.assopos.cloud')).toBe(false);
      expect(isAdminHost('admin.localhost')).toBe(true);
      expect(isAdminHost('admin.localhost:8443')).toBe(true);
      expect(isAdminHost('Admin.Localhost')).toBe(true);
    });

    it('matches ADMIN_URL env', () => {
      delete process.env.TENANT_DOMAIN_SUFFIX;
      process.env.ADMIN_URL = 'admin.assopos.pipposan.site';
      expect(isAdminHost('admin.assopos.pipposan.site')).toBe(true);
      expect(isAdminHost('admin.assopos.pipposan.site:8443')).toBe(true);
      expect(isAdminHost('admin.evil.com')).toBe(false);
      delete process.env.ADMIN_URL;
    });

    it('matches a custom TENANT_DOMAIN_SUFFIX', () => {
      process.env.TENANT_DOMAIN_SUFFIX = '.staging.assopos.cloud';
      expect(isAdminHost('admin.staging.assopos.cloud')).toBe(true);
      expect(isAdminHost('admin.assopos.cloud')).toBe(false);
    });

    it('rejects tenant hosts, lookalikes and empty input', () => {
      delete process.env.TENANT_DOMAIN_SUFFIX;
      expect(isAdminHost('alpha.assopos.cloud')).toBe(false);
      expect(isAdminHost('admin.evil.com')).toBe(false);
      expect(isAdminHost('xadmin.assopos.cloud')).toBe(false);
      expect(isAdminHost(undefined)).toBe(false);
    });
  });

  it('TENANT_SLUG env still wins (single-tenant mode)', () => {
    process.env.TENANT_SLUG = 'fixed';
    expect(resolveSlugFromHost('alpha.evil.com')).toBe('fixed');
    delete process.env.TENANT_SLUG;
  });
});
