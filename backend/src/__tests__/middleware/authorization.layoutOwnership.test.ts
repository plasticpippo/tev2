/**
 * F-07b regression: verifyLayoutOwnership must go through the tenant-scoped
 * proxy (db), so a tenant-B admin JWT asking for a tenant-A layout id gets a
 * 404 (row invisible through the tenant filter), never the row itself.
 * Unit-level: the scoped proxy injects tenantId at query time, so the mock
 * asserts (a) the middleware queries via the scoped `db` (not raw prisma) and
 * (b) a cross-tenant id (findFirst -> null, as the scoped proxy returns for
 * another tenant's row) falls through to 404.
 */
jest.mock('../../db', () => ({
  db: {
    variantLayout: { findFirst: jest.fn() },
    sharedLayout: { findFirst: jest.fn() },
  },
}));

import { verifyLayoutOwnership } from '../../middleware/authorization';
import { db } from '../../db';
import type { Request, Response, NextFunction } from 'express';

const variantFindFirst = db.variantLayout.findFirst as jest.Mock;
const sharedFindFirst = db.sharedLayout.findFirst as jest.Mock;

const makeReq = (id: string, role = 'Admin') =>
  ({
    params: { id },
    user: { id: 999, role }, // tenant-B admin
    t: (key: string) => key,
  }) as unknown as Request;

const makeRes = () => {
  const res = { statusCode: 0, body: null as unknown, status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
};

beforeEach(() => {
  variantFindFirst.mockReset();
  sharedFindFirst.mockReset();
});

describe('verifyLayoutOwnership — tenant-scoped (F-07b)', () => {
  it('uses the scoped db proxy with findFirst', async () => {
    variantFindFirst.mockResolvedValue(null);
    sharedFindFirst.mockResolvedValue(null);
    const res = makeRes();
    const next = jest.fn() as NextFunction & jest.Mock;

    await verifyLayoutOwnership(makeReq('42'), res, next);

    expect(variantFindFirst).toHaveBeenCalledWith({ where: { id: 42 } });
    expect(sharedFindFirst).toHaveBeenCalledWith({ where: { id: 42 } });
  });

  it('returns 404 for a cross-tenant layout id (invisible through the tenant filter)', async () => {
    // Scoped proxy: tenant B never sees tenant A's row -> null, null
    variantFindFirst.mockResolvedValue(null);
    sharedFindFirst.mockResolvedValue(null);
    const res = makeRes();
    const next = jest.fn() as NextFunction & jest.Mock;

    await verifyLayoutOwnership(makeReq('7'), res, next);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next() for a same-tenant layout owned by the requester', async () => {
    variantFindFirst.mockResolvedValue({ id: 7, tenantId: 2, ownerId: 999 });
    const res = makeRes();
    const next = jest.fn() as NextFunction & jest.Mock;

    await verifyLayoutOwnership(makeReq('7'), res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('still 403s a non-owner same-tenant user on an owned layout', async () => {
    variantFindFirst.mockResolvedValue({ id: 7, tenantId: 2, ownerId: 123 });
    const res = makeRes();
    const next = jest.fn() as NextFunction & jest.Mock;

    await verifyLayoutOwnership(makeReq('7', 'Cashier'), res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
});
