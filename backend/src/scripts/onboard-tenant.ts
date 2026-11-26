/**
 * Tenant onboarding/offboarding script (cloud mode).
 *
 * Onboard:  npx tsx src/scripts/onboard-tenant.ts --slug bar-roma --name "Bar Roma" \
 *             --admin-username admin --admin-password s3cret [--timezone Europe/Rome] [--access-days 30]
 * Offboard: npx tsx src/scripts/onboard-tenant.ts --slug bar-roma --disable
 *
 * Onboard delegates to services/platformService.createTenant — ONE
 * implementation shared with the platform console API (validation, Settings
 * copy, admin user creation). Disable stays local (simple status update).
 */
import { PrismaClient } from '@prisma/client';
import { runAsTenant } from '../services/tenantContext';
import { createTenant } from '../services/platformService';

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
  onboard: npx tsx src/scripts/onboard-tenant.ts --slug <slug> --name <name> --admin-username <u> --admin-password <p> [--timezone <tz>] [--access-days <n>]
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
    | { findUnique: Function; update: Function }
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
    console.log(`Tenant ${existing.id} publicId=${existing.publicId} (${slug}) set to DISABLED.`);
    return;
  }

  const name = String(args['name'] ?? '');
  const adminUsername = String(args['admin-username'] ?? '');
  const adminPassword = String(args['admin-password'] ?? '');
  const adminEmail = String(args['admin-email'] ?? '') || undefined;
  const timezone = String(args['timezone'] ?? 'Europe/Rome');
  const accessDays = args['access-days'] ? Number(args['access-days']) : undefined;

  for (const [label, value] of [['--name', name], ['--admin-username', adminUsername], ['--admin-password', adminPassword]] as const) {
    if (!value) {
      console.error(`Missing required argument ${label}`);
      process.exit(1);
    }
  }

  const tenant = await createTenant({ name, slug, timezone, adminUsername, adminPassword, adminEmail, accessDays });
  console.log(`Created tenant: id=${tenant.id} publicId=${tenant.publicId} slug=${slug} timezone=${timezone}${accessDays ? ` accessUntil=${tenant.accessUntil?.toISOString()}` : ''}`);
  console.log(`Created settings row: id from defaults of tenant 1`);
  console.log(`Created admin user: username=${adminUsername}${adminEmail ? ` email=${adminEmail}` : ''}`);
}

main()
  .catch((err: unknown) => {
    // Graceful failure (bad DSN, DB down, constraint): message + exit 1, no crash dump.
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`onboard-tenant failed: ${msg}`);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
