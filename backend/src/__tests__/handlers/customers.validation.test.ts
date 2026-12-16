/**
 * String-column length validation on /api/customers: every customers string
 * column is varchar(191), so overlong notes/address/etc must 400 at the zod
 * gate (POST) or the length guard (PUT) instead of reaching Prisma and 500ing.
 */
import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

jest.mock('../../services/customerService', () => ({
  createCustomer: jest.fn(),
  updateCustomer: jest.fn(),
  checkEmailUniqueness: jest.fn(),
}));
jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (req: Request, _res: Response, next: NextFunction) => next(),
}));

import * as customerService from '../../services/customerService';
import customersRouter from '../../handlers/customerHandler';

const createMock = customerService.createCustomer as jest.Mock;
const updateMock = customerService.updateCustomer as jest.Mock;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  (req as any).user = { id: 3, username: 'tester', role: 'ADMIN' };
  next();
});
app.use('/api/customers', customersRouter);

const created = { id: 1, name: 'ACME', notes: null };
const notes191 = 'x'.repeat(191);
const notes300 = 'x'.repeat(300);

beforeEach(() => {
  jest.clearAllMocks();
  createMock.mockResolvedValue(created);
  updateMock.mockResolvedValue(created);
});

describe('POST /api/customers string length clamps', () => {
  it('400 (not 500) when notes exceeds varchar(191)', async () => {
    const res = await request(app)
      .post('/api/customers')
      .send({ name: 'ACME', notes: notes300 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('customers.validationFailed');
    expect(createMock).not.toHaveBeenCalled();
  });

  it('passes validation and creates with exactly 191-char notes', async () => {
    const res = await request(app)
      .post('/api/customers')
      .send({ name: 'ACME', notes: notes191 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual(created);
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'ACME', notes: notes191 }),
      3
    );
  });
});

describe('PUT /api/customers/:id string length guard', () => {
  it('400 when notes exceeds varchar(191)', async () => {
    const res = await request(app)
      .put('/api/customers/1')
      .send({ notes: notes300 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('customers.validationFailed');
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('passes the guard with 191-char notes', async () => {
    const res = await request(app)
      .put('/api/customers/1')
      .send({ notes: notes191 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(created);
    expect(updateMock).toHaveBeenCalledWith(1, expect.objectContaining({ notes: notes191 }));
  });
});

// Phone format: digits, spaces and +-(). only, 6..20 chars (C4). Empty/null
// stays allowed.
describe('customer phone format validation', () => {
  it.each(['abc-def!', '123', '+3905123456789xtension999999999'])(
    'POST 400 for phone %p',
    async (phone) => {
      const res = await request(app)
        .post('/api/customers')
        .send({ name: 'ACME', phone });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('customers.invalidPhone');
      expect(createMock).not.toHaveBeenCalled();
    }
  );

  it.each(['+39 051 123 4567', '(051) 123-456', '123456', '0039.051.123456'])(
    'POST accepts phone %p',
    async (phone) => {
      const res = await request(app)
        .post('/api/customers')
        .send({ name: 'ACME', phone });
      expect(res.status).toBe(201);
      expect(createMock).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'ACME', phone }),
        3
      );
    }
  );

  it('POST accepts a missing/null phone', async () => {
    const res = await request(app)
      .post('/api/customers')
      .send({ name: 'ACME', phone: null });
    expect(res.status).toBe(201);
  });

  it('PUT 400 for a garbage phone', async () => {
    const res = await request(app)
      .put('/api/customers/1')
      .send({ phone: 'abc-def!' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('customers.invalidPhone');
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('PUT accepts a valid phone', async () => {
    const res = await request(app)
      .put('/api/customers/1')
      .send({ phone: '+39 051 123 4567' });
    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledWith(1, expect.objectContaining({ phone: '+39 051 123 4567' }));
  });
});
