/**
 * erasureService: individual anonymizeUser/anonymizeCustomer treatments,
 * snapshot scrubbing, tombstones, idempotency, and the tenant-wide sweep
 * erasure incl. the in-txn reactivation recheck.
 */
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../../prisma';

jest.mock('../../prisma', () => ({ prisma: mockDeep<PrismaClient>() }));
const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

import {
  anonymizeUser,
  anonymizeCustomer,
  eraseTenantData,
  ERASED_CREDENTIAL,
  ERASED_USER_NAME,
  customerPseudonymousRef,
  isErasedEmail,
} from '../../services/erasureService';

const USER_PUB = '11111111-1111-4111-8111-111111111111';

const itx = (mocked: DeepMockProxy<PrismaClient>) => {
  // Route the scoped proxy's $transaction through the same mock.
  (mocked.$transaction as jest.Mock).mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(mocked)
  );
  return mocked;
};

beforeEach(() => {
  jest.clearAllMocks();
  itx(mockedPrisma);
  (mockedPrisma.erasureLog as any).create.mockResolvedValue({});
  (mockedPrisma.erasureLog as any).findFirst.mockResolvedValue(null);
  (mockedPrisma.platformAuditLog.create as jest.Mock).mockResolvedValue({});
});

describe('anonymizeUser', () => {
  const user = {
    id: 5, publicId: USER_PUB, name: 'Maria Rossi', username: 'maria',
    email: 'maria@venue.it', password: 'real-hash', pin: '1234',
    totpSecret: 'secret', totpEnabled: true, tokensRevokedAt: null,
  };

  it('erases PII to deterministic values, keeps publicId, revokes tokens', async () => {
    (mockedPrisma.user as any).findUnique.mockResolvedValue(user);

    await anonymizeUser(7, 5, 'operator-1');

    expect((mockedPrisma.user as any).update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: expect.objectContaining({
        email: `erased_${USER_PUB}@erased.invalid`,
        username: `erased_${USER_PUB}`,
        name: 'Deleted User',
        password: ERASED_CREDENTIAL,
        pin: null,
        totpSecret: null,
        totpEnabled: false,
        tokensRevokedAt: expect.any(Date),
      }),
    });
    // publicId is NOT in the mutation — it is kept as the pseudonym.
    expect((mockedPrisma.user as any).update.mock.calls[0][0].data.publicId).toBeUndefined();
  });

  it('scrubs the user\'s denormalized userName snapshots by userId only', async () => {
    (mockedPrisma.user as any).findUnique.mockResolvedValue(user);

    await anonymizeUser(7, 5, 'operator-1');

    for (const model of ['transaction', 'stockAdjustment', 'orderActivityLog']) {
      expect((mockedPrisma as any)[model].updateMany).toHaveBeenCalledWith({
        where: { userId: 5 },
        data: { userName: ERASED_USER_NAME },
      });
    }
  });

  it('writes a pseudonymous USER tombstone', async () => {
    (mockedPrisma.user as any).findUnique.mockResolvedValue(user);

    await anonymizeUser(7, 5, 'operator-1');

    expect((mockedPrisma.erasureLog as any).create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scope: 'USER',
        tenantId: 7,
        pseudonymousRef: USER_PUB,
        performedBy: 'operator-1',
      }),
    });
  });

  it('is idempotent: a second run on an erased user is a no-op (one tombstone)', async () => {
    (mockedPrisma.user as any).findUnique.mockResolvedValue({ ...user, email: `erased_${USER_PUB}@erased.invalid` });

    await anonymizeUser(7, 5, 'operator-1');

    expect((mockedPrisma.user as any).update).not.toHaveBeenCalled();
    expect((mockedPrisma.erasureLog as any).create).not.toHaveBeenCalled();
  });

  it('unknown user → 404', async () => {
    (mockedPrisma.user as any).findUnique.mockResolvedValue(null);
    await expect(anonymizeUser(7, 999, 'op')).rejects.toMatchObject({ status: 404 });
  });
});

describe('anonymizeCustomer', () => {
  const customer = {
    id: 9, name: 'Mario Bianchi', email: 'mario@pec.it', phone: '333',
    vatNumber: 'IT123', fiscalCode: 'MRABNC', address: 'Via Roma 1',
    city: 'Milano', postalCode: '20100', country: 'IT', notes: 'prefers bar seats',
    deletedAt: null,
  };

  it('nulls exactly the PII column list, sets deletedAt, writes tombstone (hashed ref)', async () => {
    (mockedPrisma.customer as any).findUnique.mockResolvedValue(customer);

    await anonymizeCustomer(7, 9, 'operator-1');

    expect((mockedPrisma.customer as any).update).toHaveBeenCalledWith({
      where: { id: 9 },
      data: {
        name: 'Deleted Customer',
        email: null,
        phone: null,
        vatNumber: null,
        fiscalCode: null,
        address: null,
        city: null,
        postalCode: null,
        country: null,
        notes: null,
        deletedAt: expect.any(Date),
      },
    });
    expect((mockedPrisma.erasureLog as any).create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scope: 'CUSTOMER',
        tenantId: 7,
        pseudonymousRef: customerPseudonymousRef(7, 9),
      }),
    });
  });

  it('is idempotent on an already-erased customer', async () => {
    (mockedPrisma.customer as any).findUnique.mockResolvedValue({ ...customer, name: 'Deleted Customer', email: null });
    await anonymizeCustomer(7, 9, 'operator-1');
    expect((mockedPrisma.customer as any).update).not.toHaveBeenCalled();
    expect((mockedPrisma.erasureLog as any).create).not.toHaveBeenCalled();
  });

  it('unknown customer → 404', async () => {
    (mockedPrisma.customer as any).findUnique.mockResolvedValue(null);
    await expect(anonymizeCustomer(7, 999, 'op')).rejects.toMatchObject({ status: 404 });
  });

  it('pseudonymousRef is a hash, never a name/email', () => {
    expect(customerPseudonymousRef(7, 9)).toMatch(/^[0-9a-f]{64}$/);
    expect(isErasedEmail('erased_x@erased.invalid')).toBe(true);
    expect(isErasedEmail('mario@pec.it')).toBe(false);
  });
});

describe('eraseTenantData (sweep erasure)', () => {
  const archived = { id: 7, publicId: 't-pub-7', status: 'ARCHIVED', name: 'Rosa' };
  const active = { ...archived, status: 'ACTIVE' };

  it('anonymizes users/customers, nulls notes, scrubs snapshots, deletes residue, one TENANT tombstone + audit', async () => {
    (mockedPrisma.tenant as any).findUnique.mockResolvedValue(archived);
    (mockedPrisma.user as any).findMany.mockResolvedValue([
      { id: 5, publicId: USER_PUB },
      { id: 6, publicId: '22222222-2222-4222-8222-222222222222' },
    ]);

    const erased = await eraseTenantData(7, 90);

    expect(erased).toBe(true);
    // Per-user deterministic pseudonyms, publicId kept.
    expect((mockedPrisma.user as any).update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: expect.objectContaining({
        email: `erased_${USER_PUB}@erased.invalid`,
        name: 'Deleted User',
        password: ERASED_CREDENTIAL,
        tokensRevokedAt: expect.any(Date),
      }),
    });
    // Whole-tenant customer treatment.
    expect((mockedPrisma.customer as any).updateMany).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'Deleted Customer', email: null, notes: null, deletedAt: expect.any(Date) }),
    });
    // Free-text notes nulled; snapshots swept.
    expect((mockedPrisma.invoice as any).updateMany).toHaveBeenCalledWith({ data: { notes: null, internalNotes: null } });
    expect((mockedPrisma.receipt as any).updateMany).toHaveBeenCalledWith({ data: { notes: null, internalNotes: null } });
    expect((mockedPrisma.transaction as any).updateMany).toHaveBeenCalledWith({ data: { userName: ERASED_USER_NAME } });
    // Operational residue.
    expect((mockedPrisma.revokedToken as any).deleteMany).toHaveBeenCalled();
    expect((mockedPrisma.emailQueue as any).deleteMany).toHaveBeenCalled();
    expect((mockedPrisma.receiptGenerationQueue as any).deleteMany).toHaveBeenCalled();
    expect((mockedPrisma.invoiceGenerationQueue as any).deleteMany).toHaveBeenCalled();
    // One pseudonymous tombstone + platform audit.
    expect((mockedPrisma.erasureLog as any).create).toHaveBeenCalledTimes(1);
    expect((mockedPrisma.erasureLog as any).create).toHaveBeenCalledWith({
      data: expect.objectContaining({ scope: 'TENANT', tenantId: 7, pseudonymousRef: 't-pub-7', performedBy: 'sweep' }),
    });
    expect(mockedPrisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'TENANT_ERASED' }),
    });
  });

  it('in-txn reactivation recheck: tenant flipped to ACTIVE before the txn runs → skip, nothing written', async () => {
    // Outer resolve sees ARCHIVED; the in-txn re-read sees ACTIVE (the race).
    (mockedPrisma.tenant as any).findUnique
      .mockResolvedValueOnce(archived)
      .mockResolvedValue(active);

    const erased = await eraseTenantData(7, 90);

    expect(erased).toBe(false);
    expect((mockedPrisma.user as any).update).not.toHaveBeenCalled();
    expect((mockedPrisma.erasureLog as any).create).not.toHaveBeenCalled();
  });

  it('idempotent: second run re-applies deterministic values but writes NO second tombstone', async () => {
    (mockedPrisma.tenant as any).findUnique.mockResolvedValue(archived);
    (mockedPrisma.user as any).findMany.mockResolvedValue([{ id: 5, publicId: USER_PUB }]);
    (mockedPrisma.erasureLog as any).findFirst.mockResolvedValue({ id: 42, scope: 'TENANT', pseudonymousRef: 't-pub-7' });

    const erased = await eraseTenantData(7, 90);

    expect(erased).toBe(true);
    expect((mockedPrisma.user as any).update).toHaveBeenCalled(); // re-scrub (restore safety)
    expect((mockedPrisma.erasureLog as any).create).not.toHaveBeenCalled();
    expect(mockedPrisma.platformAuditLog.create).not.toHaveBeenCalled(); // no duplicate TENANT_ERASED audit
  });

  it('missing tenant → false, nothing written', async () => {
    (mockedPrisma.tenant as any).findUnique.mockResolvedValue(null);
    expect(await eraseTenantData(7, 90)).toBe(false);
    expect((mockedPrisma.erasureLog as any).create).not.toHaveBeenCalled();
  });
});
