import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { isTokenRevoked } from '../../services/tokenBlacklistService';
import { prisma } from '../../prisma';

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

const PUB = '11111111-1111-4111-8111-111111111111';
const resolvedUser = { id: 1, publicId: PUB, username: 'alice', role: 'Cashier', tokensRevokedAt: null };

describe('tokenBlacklistService — fail-closed revocation check (item 15)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns revoked when the digest is blacklisted', async () => {
    mockedPrisma.revokedToken.findFirst.mockResolvedValue({ id: 1 } as any);
    await expect(isTokenRevoked('some-token')).resolves.toMatchObject({ revoked: true });
  });

  it('propagates DB errors instead of returning false (fail-closed)', async () => {
    mockedPrisma.revokedToken.findFirst.mockRejectedValue(new Error('db down'));
    await expect(isTokenRevoked('some-token')).rejects.toThrow('db down');
  });

  it('checks tokensRevokedAt fallback when digest is not blacklisted', async () => {
    mockedPrisma.revokedToken.findFirst.mockResolvedValue(null);
    mockedPrisma.user.findUnique.mockResolvedValue({ ...resolvedUser, tokensRevokedAt: new Date('2026-01-02') } as any);
    // token issued before the global revoke → revoked
    await expect(
      isTokenRevoked('some-token', PUB, new Date('2026-01-01'))
    ).resolves.toMatchObject({ revoked: true });
    // token issued after the global revoke → not revoked, user resolved for req.user
    await expect(
      isTokenRevoked('some-token', PUB, new Date('2026-01-03'))
    ).resolves.toMatchObject({ revoked: false, user: { id: 1, publicId: PUB } });
    // lookup is by PUBLIC id now
    expect(mockedPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { publicId: PUB },
      select: { id: true, publicId: true, username: true, role: true, tokensRevokedAt: true },
    });
  });

  it('treats a deleted user as revoked (fail-closed, H2)', async () => {
    mockedPrisma.revokedToken.findFirst.mockResolvedValue(null);
    mockedPrisma.user.findUnique.mockResolvedValue(null);
    await expect(
      isTokenRevoked('some-token', '22222222-2222-4222-8222-222222222222', new Date())
    ).resolves.toMatchObject({ revoked: true, user: null });
  });

  it('treats an unknown tenant publicId claim as revoked (fail closed)', async () => {
    mockedPrisma.revokedToken.findFirst.mockResolvedValue(null);
    mockedPrisma.tenant.findUnique.mockResolvedValue(null);
    await expect(
      isTokenRevoked('some-token', PUB, new Date(), '33333333-3333-4333-8333-333333333333')
    ).resolves.toMatchObject({ revoked: true, user: null });
  });

  it('propagates DB errors from the tokensRevokedAt lookup too', async () => {
    mockedPrisma.revokedToken.findFirst.mockResolvedValue(null);
    mockedPrisma.user.findUnique.mockRejectedValue(new Error('db down'));
    await expect(isTokenRevoked('some-token', PUB, new Date())).rejects.toThrow('db down');
  });
});
