/**
 * Tenant onboarding/offboarding script (cloud mode).
 *
 * Onboard:  npx tsx src/scripts/onboard-tenant.ts --slug bar-roma --name "Bar Roma" \
 *             --admin-username admin --admin-password s3cret [--timezone Europe/Rome]
 * Offboard: npx tsx src/scripts/onboard-tenant.ts --slug bar-roma --disable
 *
 * TENANT-MERGE: Tenant model + settings tenancy arrive with the tenancy
 * migration. Creates run inside runAsTenant so the tenant-scoped client
 * stamps consistent tenantIds once it lands; until then tenant lookup is
 * optional-chained and the script exits with a clear error pre-migration.
 */
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../utils/password';
import { runAsTenant } from '../services/tenantContext';

const prisma = new PrismaClient();

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--disable') {
      args['disable'] = true;
    } else if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function usage(): never {
  console.log(`Usage:
  onboard: npx tsx src/scripts/onboard-tenant.ts --slug <slug> --name <name> --admin-username <u> --admin-password <p> [--timezone <tz>]
  offboard (disable): npx tsx src/scripts/onboard-tenant.ts --slug <slug> --disable`);
  process.exit(0);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args['help'] || args['h'] || (!args['slug'] && !args['disable'])) {
    usage();
  }

  const slug = String(args['slug'] ?? '');

  const tenantModel = (prisma as unknown as Record<string, unknown>).tenant as
    | { findUnique: Function; create: Function; update: Function }
    | undefined;

  if (!tenantModel) {
    console.error('Tenant model not found — run the tenancy migration first (prisma migrate deploy), then retry.');
    process.exit(1);
  }

  const existing = await tenantModel.findUnique({ where: { slug } });

  if (args['disable']) {
    if (!existing) {
      console.error(`Tenant with slug '${slug}' not found.`);
      process.exit(1);
    }
    await runAsTenant(existing.id, async () => {
      await tenantModel.update({ where: { id: existing.id }, data: { status: 'DISABLED' } });
    });
    console.log(`Tenant ${existing.id} (${slug}) set to DISABLED.`);
    return;
  }

  if (existing) {
    console.error(`Tenant with slug '${slug}' already exists (id ${existing.id}). Refusing to create a duplicate.`);
    process.exit(1);
  }

  const name = String(args['name'] ?? '');
  const adminUsername = String(args['admin-username'] ?? '');
  const adminPassword = String(args['admin-password'] ?? '');
  const adminEmail = String(args['admin-email'] ?? '') || null;
  const timezone = String(args['timezone'] ?? 'Europe/Rome');

  for (const [label, value] of [['--name', name], ['--admin-username', adminUsername], ['--admin-password', adminPassword]] as const) {
    if (!value) {
      console.error(`Missing required argument ${label}`);
      process.exit(1);
    }
  }

  // TENANT-MERGE: after the migration, Settings/User creates below belong
  // inside runAsTenant so the scoped client stamps tenantId automatically.
  const tenant = await tenantModel.create({
    data: { slug, name, timezone, status: 'ACTIVE' },
  });

  await runAsTenant(tenant.id, async () => {
    // Copy tenant 1's settings row as defaults, overriding ids.
    const defaults = await prisma.settings.findFirst({ where: { id: 1 } });
    const { id: _omit, ...settingsData } = defaults ?? {};
    void _omit;
    await prisma.settings.create({ data: { ...settingsData } as any });

    const hashed = await hashPassword(adminPassword);
    const admin = await prisma.user.create({
      data: { tenantId: tenant.id, name: `Admin ${name}`, username: adminUsername, password: hashed, role: 'Admin', email: adminEmail },
    });
    console.log(`Created tenant: id=${tenant.id} slug=${slug} timezone=${timezone}`);
    console.log(`Created settings row: id from defaults of tenant 1`);
    console.log(`Created admin user: id=${admin.id} username=${adminUsername}${adminEmail ? ` email=${adminEmail}` : ''}`);
  });
}

main()
  .catch((err: unknown) => {
    // Graceful failure (bad DSN, DB down, constraint): message + exit 1, no crash dump.
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`onboard-tenant failed: ${msg}`);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
