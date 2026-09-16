// Probe: does the fail-closed tenant proxy drop the tenant predicate when a
// scoped op is called with NO args / empty args? (suspicion from .probe.mjs)
// Real DB: seeds Category rows for tenant 1 and 2 via BASE client, then calls
// the wrapped client inside runAsTenant(1) and checks results are tenant-1 only.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'mysql://root:root@127.0.0.1:3308/assopos';
process.env.CLOUD_MODE = '1';

const { PrismaClient } = await import('@prisma/client');
const base = new PrismaClient();

const { buildTenantScopedPrisma } = await import('../src/tenancy/prismaTenantExtension.ts');
const { runAsTenant } = await import('../src/services/tenantContext.ts');

const db = buildTenantScopedPrisma(base);

// Seed explicit rows via the BASE client (bypasses the proxy on purpose).
for (const name of ['probe-t1', 'probe-t1b']) {
  await base.category.deleteMany({ where: { tenantId: 1, name } });
  await base.category.create({ data: { tenantId: 1, name } });
}
for (const name of ['probe-t2', 'probe-t2b']) {
  await base.category.deleteMany({ where: { tenantId: 2, name } });
  await base.category.create({ data: { tenantId: 2, name } });
}

let failures = 0;
const assertOnlyT1 = (label, rows) => {
  const bad = rows.filter((r) => r.tenantId !== 1);
  const ok = bad.length === 0 && rows.length >= 2;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} — ${rows.length} rows, foreign=${bad.length}`);
  if (!ok) failures++;
};

await runAsTenant(1, async () => {
  const many = await db.category.findMany();
  assertOnlyT1('findMany() no args', many);

  const first = await db.category.findFirst();
  const okFirst = !!first && first.tenantId === 1;
  console.log(`${okFirst ? 'PASS' : 'FAIL'}  findFirst() no args — tenantId=${first?.tenantId}`);
  if (!okFirst) failures++;

  const cnt = await db.category.count();
  const scoped = many.filter((c) => c.name.startsWith('probe-')).length;
  const ok = cnt === scoped;
  console.log(`${ok ? 'PASS' : 'FAIL'}  count() no args — count=${cnt}, tenant1-probe rows=${scoped}`);
  if (!ok) failures++;
});

// Also: no-context-at-all must still throw (fail-closed intact).
let threw = false;
try {
  await db.category.findMany();
} catch (e) {
  threw = e.name === 'TenantContextRequiredError';
}
console.log(`${threw ? 'PASS' : 'FAIL'}  no-context findMany throws TenantContextRequiredError`);

await base.$disconnect();
process.exit(failures || !threw ? 1 : 0);
