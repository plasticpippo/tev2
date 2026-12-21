import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { consumptionReportsRouter } from '../../handlers/consumptionReports';

// Guards finding 11: itemised report totals must be keyed by stockItemId so
// two distinct stock items sharing a name stay separate rows in totals.
jest.mock('../../db', () => ({ db: { stockConsumptionLedger: { findMany: jest.fn() } } }));
jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../../utils/logger', () => ({ logError: jest.fn() }));

import { db } from '../../db';

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  next();
});
app.use('/api/consumption-reports', consumptionReportsRouter);

const itemA = '123e4567-e89b-42d3-a456-426614174000';
const itemB = '123e4567-e89b-42d3-a456-426614174001';

describe('GET /api/consumption-reports/itemised — totals keyed by stockItemId (finding 11)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('keeps two same-named stock items as separate totals rows', async () => {
    const row = (stockItemId: string, quantity: number) => ({
      id: stockItemId,
      stockItemId,
      variantId: 'v1',
      productId: 'p1',
      productName: 'Vodka',
      variantName: 'Shot',
      categoryId: 1,
      categoryName: 'Spirits',
      quantity,
      stockItem: { id: stockItemId, name: 'Vodka 1L', type: 'BOTTLE' },
    });
    (db.stockConsumptionLedger.findMany as jest.Mock).mockResolvedValue([
      row(itemA, 3),
      row(itemB, 4),
    ]);

    const res = await request(app)
      .get('/api/consumption-reports/itemised')
      .query({ startDate: '2026-01-01', endDate: '2026-01-31' });

    expect(res.status).toBe(200);
    // Details were already separate; totals must be too.
    expect(res.body.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stockItemId: itemA, totalQuantity: 3 }),
        expect.objectContaining({ stockItemId: itemB, totalQuantity: 4 }),
      ])
    );
    // Merging by name would produce exactly one totals row — guard against it.
    expect(res.body.totals).toHaveLength(2);
  });
});

describe('GET /api/consumption-reports/itemised — date validation (bug 019)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['garbage start', { startDate: '61231-02-02', endDate: '2026-12-01' }],
    ['garbage end', { startDate: '2026-12-01', endDate: 'not-a-date' }],
    ['start after end', { startDate: '2026-12-31', endDate: '2026-12-01' }],
  ])('400s (not 500) on %s, same shape as analytics date validation', async (_name, query) => {
    const res = await request(app)
      .get('/api/consumption-reports/itemised')
      .query(query);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'errors:analytics.invalidDateFormat' });
    expect(db.stockConsumptionLedger.findMany).not.toHaveBeenCalled();
  });

  it('still accepts single-sided dates', async () => {
    (db.stockConsumptionLedger.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .get('/api/consumption-reports/itemised')
      .query({ startDate: '2026-01-01' });

    expect(res.status).toBe(200);
    expect(db.stockConsumptionLedger.findMany).toHaveBeenCalledTimes(1);
  });
});
