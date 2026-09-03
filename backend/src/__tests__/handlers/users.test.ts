import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { usersRouter } from '../../handlers/users';
import { prisma } from '../../prisma';
import * as passwordUtils from '../../utils/password';

jest.mock('../../prisma', () => ({
  prisma: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'caller', role: currentCallerRole };
    next();
  },
}));

// Role of the (mocked) authenticated caller per test
let currentCallerRole = 'ADMIN';

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  isAdminRole: (role: string | undefined) => role === 'ADMIN' || role === 'Admin',
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../../middleware/csrf', () => ({
  sendCsrfToken: jest.fn(),
  clearCsrfToken: jest.fn(),
}));

jest.mock('../../utils/jwtSecretValidation', () => ({
  validateJwtSecret: jest.fn(),
}));

const mockedPrisma = prisma as unknown as DeepMockProxy<PrismaClient>;
const realCompare = jest.requireActual('../../utils/password');

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string, _opts?: any) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/users', usersRouter);

describe('POST /api/users/login — timing equalization (item 17)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('runs a bcrypt compare (dummy hash) for unknown users and still 401s', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue(null);
    const compareSpy = jest.spyOn(realCompare, 'comparePassword').mockResolvedValue(false);

    const res = await request(app)
      .post('/api/users/login')
      .send({ username: 'ghost', password: 'whatever' });

    expect(res.status).toBe(401);
    expect(compareSpy).toHaveBeenCalledTimes(1);
    compareSpy.mockRestore();
  });
});

describe('PUT /api/users/:id — password policy (item 16)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentCallerRole = 'CASHIER';
  });

  it('rejects a short new password (min 12)', async () => {
    const res = await request(app)
      .put('/api/users/1')
      .send({ password: 'short' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/12/);
  });

  it('requires currentPassword for non-admin self password change', async () => {
    mockedPrisma.user.findUnique.mockResolvedValue({ id: 1, password: 'hash' } as any);

    const res = await request(app)
      .put('/api/users/1')
      .send({ password: 'a-valid-long-password' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/currentPassword/);
  });
});
