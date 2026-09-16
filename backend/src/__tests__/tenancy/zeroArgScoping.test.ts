import { scopeArgs, TenantContextRequiredError } from '../../tenancy/prismaTenantExtension';
import { runWithTenantContext } from '../../services/tenantContext';

process.env.CLOUD_MODE = '1';

/**
 * Regression lock for the zero-arg scoping hole: ops called with NO arguments
 * must still receive the injected tenant predicate (the wrapper used to pass
 * `undefined` to the base client, discarding the mutation — probed live on
 * MySQL: findMany() with no args returned every tenant's rows).
 */
describe('tenant scoping: zero-arg calls', () => {
  it('injects where {AND:[{tenantId}]} on a no-args findMany', () => {
    runWithTenantContext(7, () => {
      const args = {} as Parameters<typeof scopeArgs>[2];
      scopeArgs('Category', 'findMany', args);
      expect(args.where).toEqual({ AND: [{ tenantId: 7 }] });
    });
  });

  it('scopes a no-args count / updateMany / deleteMany the same way', () => {
    runWithTenantContext(7, () => {
      for (const op of ['count', 'updateMany', 'deleteMany'] as const) {
        const args = {} as Parameters<typeof scopeArgs>[2];
        scopeArgs('Category', op, args);
        expect(args.where).toEqual({ AND: [{ tenantId: 7 }] });
      }
    });
  });

  it('still fails closed with no tenant context at all', () => {
    expect(() => scopeArgs('Category', 'findMany', {} as never)).toThrow(
      TenantContextRequiredError
    );
  });
});
