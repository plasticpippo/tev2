/**
 * POST /api/customers/:id/anonymize — admin-only explicit GDPR erasure route:
 * 204 on success (service does the column treatment), 404 passthrough when the
 * customer doesn't exist.
 */
import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-only-secret-0123456789abcdef0123456789abcdef-not-a-real-credential';

jest.mock('../../services/erasureService', () => ({
  anonymizeCustomer: jest.fn(),
}));
jest.mock('../../services/tenantContext', () => ({
  getTenantContext: () => 7,
}));
jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (req: Request, _res: Response, next: NextFunction) => next(),
}));

import { anonymizeCustomer } from '../../services/erasureService';
import customersRouter from '../../handlers/customerHandler';

const anonymizeMock = anonymizeCustomer as jest.Mock;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  (req as any).user = { id: 3, username: 'admin', role: 'ADMIN' };
  next();
});
app.use('/api/customers', customersRouter);

beforeEach(() => {
  jest.clearAllMocks();
  anonymizeMock.mockResolvedValue(undefined);
});

describe('POST /api/customers/:id/anonymize', () => {
  it('erases via the service and returns 204', async () => {
    const res = await request(app).post('/api/customers/9/anonymize');
    expect(res.status).toBe(204);
    expect(anonymizeMock).toHaveBeenCalledWith(7, 9, '3');
  });

  it('404 passthrough when the customer does not exist', async () => {
    anonymizeMock.mockRejectedValue(Object.assign(new Error('Customer not found'), { status: 404 }));
    const res = await request(app).post('/api/customers/999/anonymize');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('customers.notFound');
  });

  it('500 on unexpected failure', async () => {
    anonymizeMock.mockRejectedValue(new Error('db down'));
    const res = await request(app).post('/api/customers/9/anonymize');
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('customers.anonymizeFailed');
  });
});
