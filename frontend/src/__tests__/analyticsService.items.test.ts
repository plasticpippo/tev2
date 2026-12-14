import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/apiBase', () => ({
  apiUrl: (p: string) => p,
  getAuthHeaders: () => ({}),
  makeApiRequest: vi.fn()
}));

import { makeApiRequest } from '../../services/apiBase';
import { fetchStaffPerformance, fetchTillSales } from '../../services/analyticsService';

const mockedRequest = vi.mocked(makeApiRequest);

beforeEach(() => {
  mockedRequest.mockReset();
});

describe('analyticsService {items} envelope unwrapping', () => {
  it('fetchStaffPerformance returns the items array', async () => {
    const item = { userId: 'u1', userName: 'Alice', txCount: 3, gross: 100, tip: 5, avgTx: 33.33 };
    mockedRequest.mockResolvedValueOnce({ items: [item] });
    await expect(fetchStaffPerformance('2026-01-01', '2026-01-31')).resolves.toEqual([item]);
  });

  it('fetchTillSales returns the items array', async () => {
    const item = { tillId: 't1', tillName: 'Bar', txCount: 2, gross: 50 };
    mockedRequest.mockResolvedValueOnce({ items: [item] });
    await expect(fetchTillSales('2026-01-01', '2026-01-31')).resolves.toEqual([item]);
  });

  it('returns [] when items is missing', async () => {
    mockedRequest.mockResolvedValue({});
    await expect(fetchStaffPerformance('a', 'b')).resolves.toEqual([]);
    mockedRequest.mockResolvedValue({});
    await expect(fetchTillSales('a', 'b')).resolves.toEqual([]);
  });
});
