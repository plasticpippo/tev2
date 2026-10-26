import { createTenant } from '../../services/platformService';

// Reserved slugs are rejected BEFORE any DB access, so this is a pure unit
// test: no connection, no mocks. (Format violations go through the same
// pre-DB validation path.)
describe('createTenant — reserved slug & format rejection (no DB)', () => {
  it('rejects control-plane slugs', async () => {
    for (const slug of ['admin', 'www', 'app', 'api']) {
      await expect(
        createTenant({ name: 'X', slug, adminUsername: 'a', adminPassword: 'long-enough-password' })
      ).rejects.toThrow(/reserved/);
    }
  });

  it('rejects slug format violations', async () => {
    for (const slug of ['A', 'UPPER', 'has space', '-lead', 'trail-', 'x', 'a'.repeat(41)]) {
      await expect(
        createTenant({ name: 'X', slug, adminUsername: 'a', adminPassword: 'long-enough-password' })
      ).rejects.toThrow(/Invalid slug/);
    }
  });

  it('rejects short admin passwords before any DB access', async () => {
    await expect(
      createTenant({ name: 'X', slug: 'valid-slug', adminUsername: 'a', adminPassword: 'short' })
    ).rejects.toThrow(/at least 12/);
  });
});
