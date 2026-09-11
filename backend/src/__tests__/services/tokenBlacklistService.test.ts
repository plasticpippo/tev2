import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { isTokenRevoked } from '../../services/tokenBlacklistService';
import { prisma } from '../../prisma';

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;

describe('tokenBlacklistService — fail-closed revocation check (item 15)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns true when the digest is blacklisted', async () => {
    mockedPrisma.revokedToken.findUnique.mockResolvedValue({ id: 1 } as any);
    await expect(isTokenRevoked('some-token')).resolves.toBe(true);
  });

  it('propagates DB errors instead of returning false (fail-closed)', async () => {
    mockedPrisma.revokedToken.findUnique.mockRejectedValue(new Error('db down'));
    await expect(isTokenRevoked('some-token')).rejects.toThrow('db down');
  });

  it('checks tokensRevokedAt fallback when digest is not blacklisted', async () => {
    mockedPrisma.revokedToken.findUnique.mockResolvedValue(null);
    mockedPrisma.user.findUnique.mockResolvedValue({ tokensRevokedAt: new Date('2026-01-02') } as any);
    // token issued before the global revoke → revoked
    await expect(
      isTokenRevoked('some-token', 1, new Date('2026-01-01'))
    ).resolves.toBe(true);
    // token issued after the global revoke → not revoked
    await expect(
      isTokenRevoked('some-token', 1, new Date('2026-01-03'))
    ).resolves.toBe(false);
  });

  it('treats a deleted user as revoked (fail-closed, H2)', async () => {
    mockedPrisma.revokedToken.findUnique.mockResolvedValue(null);
    mockedPrisma.user.findUnique.mockResolvedValue(null);
    await expect(
      isTokenRevoked('some-token', 999, new Date())
    ).resolves.toBe(true);
  });

  it('propagates DB errors from the tokensRevokedAt lookup too', async () => {
    mockedPrisma.revokedToken.findUnique.mockResolvedValue(null);
    mockedPrisma.user.findUnique.mockRejectedValue(new Error('db down'));
    await expect(isTokenRevoked('some-token', 1, new Date())).rejects.toThrow('db down');
  });
});
