/** Semantics check for the tenant wrapper against a real MySQL (no tenantId columns yet).
 *  Run: DATABASE_URL=mysql://root:root@localhost:3308/mysql node scripts/ext-semantics-check.cjs
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'mysql://root:root@localhost:3308/mysql';
const { PrismaClient } = require('@prisma/client');
const tc = require('/tmp/tenancy-dist/services/tenantContext.js');
const f = require('/tmp/tenancy-dist/tenancy/prismaTenantExtension.js');
const base = new PrismaClient();
const db = f.buildTenantScopedPrisma(base);

async function main() {
  // 1. findUnique -> findFirst rewrite with AND tenant filter (visible in rendered args)
  try {
    await tc.runAsTenant(1, () => db.user.findUnique({ where: { id: -1 } }));
  } catch (e) {
    console.log('findUnique rewritten to findFirst:', /findFirst/.test(e.message));
    console.log('findUnique carries AND tenantId:1:', /AND/.test(e.message) && /tenantId:\s*1/.test(e.message));
  }

  // 2. create forces tenantId into data
  try {
    await tc.runAsTenant(1, () => db.user.create({ data: { name: 'x' } }));
    console.log('create unexpectedly succeeded');
  } catch (e) {
    console.log('create data stamped:', /tenantId:\s*1/.test(e.message) ? 'yes' : 'no');
  }

  // 3. conflicting tenantId -> mismatch error
  try {
    await tc.runAsTenant(1, () => db.user.create({ data: { name: 'x', tenantId: 999 } }));
    console.log('conflict unexpectedly accepted');
  } catch (e) {
    console.log('create conflict rejected:', e.message.startsWith('tenant mismatch') ? 'yes' : e.message.slice(0, 60));
  }

  // 4. batch transaction through db is scoped
  try {
    await db.$transaction([db.user.count()]);
    console.log('batch tx unscoped!');
  } catch (e) {
    console.log('batch tx scoped:', e instanceof f.TenantContextRequiredError ? 'yes' : e.name);
  }

  console.log('SEMANTICS CHECK: done');
}

main()
  .catch((e) => { console.error('ERR', e.message.slice(0, 200)); process.exit(1); })
  .finally(() => base.$disconnect());
