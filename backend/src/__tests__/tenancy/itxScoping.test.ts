process.env.CLOUD_MODE = '1';

import { buildTenantScopedPrisma } from '../../tenancy/prismaTenantExtension';
import { runAsTenant } from '../../services/tenantContext';

/**
 * Fake base client shaped like Prisma: model delegates are plain objects with
 * raw methods; $transaction(callback) hands the callback a tx client exposing
 * the SAME raw delegates + a truthy $extends (like a real itx client).
 * findFirst is recorded because scopeArgs rewrites findUnique -> findFirst.
 */
const makeBaseClient = () => {
  const tableCheck = {
    findUnique: jest.fn(() => null),
    findFirst: jest.fn((args: any) => { void args; return null; }),
  };
  const base: any = { tableCheck };
  base.$transaction = jest.fn(async (cb: (tx: any) => any) => cb({
    tableCheck,
    $extends: () => ({}), // truthy, like a real itx client
  }));
  return { base, tableCheck };
};

describe('buildTenantScopedPrisma — interactive transactions', () => {
  test('itx callback tx client is tenant-scoped (where gains tenantId)', async () => {
    const { base, tableCheck } = makeBaseClient();
    const db = buildTenantScopedPrisma(base);

    await runAsTenant(7, () => db.$transaction(async (tx: any) => {
      await tx.tableCheck.findUnique({ where: { id: 1 } });
    }));

    // findUnique was rewritten to findFirst on the RAW tx delegate
    expect(tableCheck.findFirst).toHaveBeenCalledTimes(1);
    const recorded = (tableCheck.findFirst as jest.Mock).mock.calls[0][0];
    expect(recorded.where.AND).toEqual([{ id: 1 }, { tenantId: 7 }]);
  });

  test('a different tenant id in context produces a different predicate', async () => {
    const { base, tableCheck } = makeBaseClient();
    const db = buildTenantScopedPrisma(base);

    await runAsTenant(54, () => db.$transaction(async (tx: any) => {
      await tx.tableCheck.findUnique({ where: { id: 1 } });
    }));

    const recorded = (tableCheck.findFirst as jest.Mock).mock.calls[0][0];
    expect(recorded.where.AND).toEqual([{ id: 1 }, { tenantId: 54 }]);
  });

  test('batch/array $transaction passes through untouched', async () => {
    const { base } = makeBaseClient();
    const op = Promise.resolve(1);
    base.$transaction.mockImplementationOnce((ops: any[]) => Promise.all(ops));
    const db = buildTenantScopedPrisma(base);
    const res = await runAsTenant(7, () => db.$transaction([op] as any));
    expect(res).toEqual([1]);
    // batch arg passed straight through, identity intact
    expect((base.$transaction as jest.Mock).mock.calls[0][0][0]).toBe(op);
  });
});
