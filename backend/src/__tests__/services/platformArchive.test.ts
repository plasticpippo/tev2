/**
 * Service-level archive semantics against the real platformService:
 * export-first ordering, 502 on export failure, ARCHIVED+archivedAt write,
 * TENANT_ARCHIVED audit, 409 on already-archived, PATCH-level reactivation
 * clearing archivedAt (TENANT_REACTIVATED audit), and export of an ARCHIVED
 * tenant still returning the full document.
 */
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../../prisma';

jest.mock('../../prisma', () => ({ prisma: mockDeep<PrismaClient>() }));
const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

import { archiveTenant, updateTenant } from '../../services/platformService';
import { buildTenantExport, TENANT_EXPORT_MODELS } from '../../services/tenantExport';

jest.mock('../../middleware/tenant', () => ({ clearTenantCache: jest.fn() }));

const TENANT_PUB = '77777777-7777-4777-8777-777777777777';

const activeRow = { id: 7, publicId: TENANT_PUB, slug: 'rosa', name: 'Rosa', status: 'ACTIVE', archivedAt: null };
const archivedRow = { ...activeRow, status: 'ARCHIVED', archivedAt: new Date() };

beforeEach(() => {
  // reset (not clear): the reject-all loops below must not leak into other tests.
  jest.resetAllMocks();
  (mockedPrisma.tenant as any).findUnique.mockImplementation(({ where }: any) =>
    Promise.resolve(where.id === 7 ? activeRow : where.publicId === TENANT_PUB ? activeRow : null)
  );
  (mockedPrisma.tenant as any).update.mockResolvedValue(archivedRow);
  (mockedPrisma.platformAuditLog.create as jest.Mock).mockResolvedValue({});
});

describe('archiveTenant — export-first offboarding', () => {
  it('successful export → ARCHIVED + archivedAt + TENANT_ARCHIVED audit, doc returned', async () => {
    // Export fan-out: first model resolves, all others resolve too.
    (mockedPrisma.product as any).findMany.mockResolvedValue([{ id: 1, name: 'Espresso' }]);
    (mockedPrisma.user as any).findMany.mockResolvedValue([]);

    const { tenant, export: doc } = await archiveTenant(TENANT_PUB);

    expect(tenant.status).toBe('ARCHIVED');
    expect(doc.data.product).toEqual([{ id: 1, name: 'Espresso' }]);
    expect((mockedPrisma.tenant as any).update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: expect.objectContaining({ status: 'ARCHIVED', archivedAt: expect.any(Date) }),
    });
    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'TENANT_ARCHIVED' }),
    });
  });

  it('export throws → 502 and the Tenant row is NOT touched (export-first)', async () => {
    // Force EVERY model to reject (mockDeep's unset findMany resolves, which
    // would count as a successful empty export).
    for (const model of TENANT_EXPORT_MODELS) {
      ((mockedPrisma as any)[model] as any)?.findMany?.mockRejectedValue?.(new Error('db down'));
    }

    await expect(archiveTenant(TENANT_PUB)).rejects.toMatchObject({ status: 502 });
    expect((mockedPrisma.tenant as any).update).not.toHaveBeenCalled();
    expect(mockedPrisma.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('every model skipped → 502, tenant unchanged', async () => {
    (mockedPrisma.product as any).findMany.mockRejectedValue(new Error('db down'));
    (mockedPrisma.user as any).findMany.mockRejectedValue(new Error('db down'));
    // All remaining models unmocked → mockDeep returns undefined → data[model]
    // undefined without throwing... so force a global reject instead.
    for (const model of TENANT_EXPORT_MODELS) {
      ((mockedPrisma as any)[model] as any)?.findMany?.mockRejectedValue?.(new Error('db down'));
    }

    await expect(archiveTenant(TENANT_PUB)).rejects.toMatchObject({ status: 502 });
    expect((mockedPrisma.tenant as any).update).not.toHaveBeenCalled();
  });

  it('already-archived tenant → 409', async () => {
    (mockedPrisma.tenant as any).findUnique.mockResolvedValue(archivedRow);
    await expect(archiveTenant(TENANT_PUB)).rejects.toMatchObject({ status: 409 });
  });

  it('unknown tenant → 404', async () => {
    (mockedPrisma.tenant as any).findUnique.mockResolvedValue(null);
    await expect(archiveTenant(TENANT_PUB)).rejects.toMatchObject({ status: 404 });
  });
});

describe('export of an ARCHIVED tenant (post-archive, pre-sweep)', () => {
  it('buildTenantExport returns the full JSON for an archived tenant', async () => {
    (mockedPrisma.product as any).findMany.mockResolvedValue([{ id: 2, name: 'Latte' }]);
    (mockedPrisma.tenant as any).findUnique.mockResolvedValue(archivedRow);

    const doc = await buildTenantExport(7);
    expect(doc.data.product).toEqual([{ id: 2, name: 'Latte' }]);
    expect(doc.filename).toContain(TENANT_PUB);
    expect(doc.skipped).toEqual([]);
  });
});

describe('updateTenant — ARCHIVED→ACTIVE reactivation', () => {
  it('sets ACTIVE, clears archivedAt, audits TENANT_REACTIVATED', async () => {
    (mockedPrisma.tenant as any).findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve(where.publicId === TENANT_PUB ? archivedRow : where.id === 7 ? { status: 'ARCHIVED', accessUntil: null } : null)
    );
    (mockedPrisma.tenant as any).update.mockResolvedValue({ ...activeRow });

    const tenant = await updateTenant(TENANT_PUB, { status: 'ACTIVE' });

    expect(tenant.status).toBe('ACTIVE');
    expect((mockedPrisma.tenant as any).update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { status: 'ACTIVE', archivedAt: null },
    });
    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'TENANT_REACTIVATED' }),
    });
  });

  it('DISABLED→ACTIVE (never archived) still audits TENANT_REENABLED', async () => {
    (mockedPrisma.tenant as any).findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve(where.publicId === TENANT_PUB ? { ...activeRow, status: 'DISABLED' } : where.id === 7 ? { status: 'DISABLED', accessUntil: null } : null)
    );

    await updateTenant(TENANT_PUB, { status: 'ACTIVE' });
    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'TENANT_REENABLED' }),
    });
  });
});
