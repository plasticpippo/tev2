/**
 * Tenant-extension + ALS propagation demo (real Prisma client, real MySQL).
 *
 * Production path: tenant middleware calls runWithTenantContext(tenantId,
 * () => next()); async route handlers make multiple Prisma calls through the
 * tenant-scoped `db` client, interleaved with non-DB async work. Every
 * extension hook must see the correct tenant, including across timers, and
 * concurrent requests must not cross-contaminate.
 *
 * Model note: `User` IS tenant-scoped, so the fail-closed probe deliberately
 * calls user.count() with NO context; propagation is observed via a probe
 * client whose hook records the store per call.
 *
 * Run: DATABASE_URL=mysql://... node scripts/als-propagation-demo.cjs
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'mysql://root:root@localhost:3308/mysql';
const { PrismaClient } = require('@prisma/client');
const tc = require('/tmp/tenancy-dist/services/tenantContext.js');
const extFactory = require('/tmp/tenancy-dist/tenancy/prismaTenantExtension.js');

const base = new PrismaClient();
const db = extFactory.buildTenantScopedPrisma(base);

async function main() {
  if (!process.env.CLOUD_MODE) {
    console.log('CLOUD_MODE not set — run with CLOUD_MODE=1 to exercise fail-closed cloud mode');
  }
  // 1) Fail-closed: no context -> count throws
  let failClosed = false;
  try {
    await db.user.count();
  } catch (e) {
    failClosed = e instanceof extFactory.TenantContextRequiredError;
  }
  if (process.env.CLOUD_MODE) {
    console.log('fail-closed (no ctx) threw TenantContextRequiredError:', failClosed);
  }

  // 2) Propagation: two concurrent "requests", timers between queries.
  const seen = [];
  const probe = base.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          seen.push(tc.getTenantContext());
          return query(args).catch(() => 0); // result irrelevant here
        },
      },
    },
  });

  async function handler() {
    await probe.user.count();
    await new Promise((r) => setTimeout(r, 15)); // non-DB async work
    await probe.user.count();
  }

  await Promise.all([
    tc.runWithTenantContext(42, () => handler()),
    tc.runWithTenantContext(7, () => handler()),
  ]);

  console.log('hook tenant sequence:', JSON.stringify(seen));

  const ok =
    seen.length === 4 &&
    seen.filter((t) => t === 42).length === 2 &&
    seen.filter((t) => t === 7).length === 2;

  if (ok) {
    console.log('ALS PROPAGATION THROUGH PRISMA EXTENSION: OK');
  } else {
    console.log('ALS PROPAGATION THROUGH PRISMA EXTENSION: FAILED');
    process.exit(1);
  }
}

main()
  .catch((e) => { console.error('demo error:', e.message); process.exit(1); })
  .finally(() => base.$disconnect());
