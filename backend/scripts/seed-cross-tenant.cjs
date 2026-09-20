/* Seed two tenants (alpha, beta) for the cross-tenant acceptance run.
 * Uses the base prisma client with explicit tenantId — the fail-closed
 * extension is only wired into the backend's `db`, not the raw client. */
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');

const prisma = new PrismaClient();
const SALT_ROUNDS = 12; // matches backend src/utils/password.ts

async function main() {
  const hash = await bcrypt.hash('Passw0rd!accept', SALT_ROUNDS);

  for (const [i, t] of [
    { slug: 'alpha', name: 'Alpha Test Tenancy' },
    { slug: 'beta', name: 'Beta Test Tenancy' },
  ].entries()) {
    const tenant = await prisma.tenant.upsert({
      where: { slug: t.slug },
      create: { slug: t.slug, name: t.name },
      update: {},
    });

    await prisma.settings.upsert({
      where: { tenantId: tenant.id },
      create: {
        tenantId: tenant.id,
        taxMode: 'exclusive',
        autoStartTime: '00:00',
        businessName: t.name,
      },
      update: {},
    });

    await prisma.user.upsert({
      where: { tenantId_username: { tenantId: tenant.id, username: `admin-${t.slug}` } },
      create: {
        tenantId: tenant.id,
        name: `Admin ${t.slug}`,
        username: `admin-${t.slug}`,
        password: hash,
        role: 'ADMIN',
      },
      update: {},
    });

    let cat = await prisma.category.findFirst({
      where: { tenantId: tenant.id, name: `cat-${t.slug}` },
    });
    if (!cat) {
      cat = await prisma.category.create({
        data: { tenantId: tenant.id, name: `cat-${t.slug}` },
      });
    }

    for (let p = 1; p <= 2; p++) {
      const existing = await prisma.product.findFirst({
        where: { tenantId: tenant.id, name: `prod-${t.slug}-${p}` },
      });
      if (!existing) {
        await prisma.product.create({
          data: {
            tenantId: tenant.id,
            name: `prod-${t.slug}-${p}`,
            categoryId: cat.id,
            // The POS grid renders one tile per VARIANT; a variant-less product
            // is invisible in the grid. Always seed a Standard variant.
            variants: { create: [{ tenantId: tenant.id, name: 'Standard', price: 5.0 }] },
          },
        });
      }
    }

    const till = await prisma.till.findFirst({
      where: { tenantId: tenant.id, name: `till-${t.slug}` },
    });
    if (!till) {
      await prisma.till.create({
        data: { tenantId: tenant.id, name: `till-${t.slug}` },
      });
    }

    console.log(
      `seeded ${t.slug}: tenantId=${tenant.id} admin=admin-${t.slug} 2 products 1 till 1 settings`
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
