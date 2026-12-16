import { describe, it, expect, vi, afterEach } from 'vitest';
import { toCsv, bucketDayHour, rangeToParams } from '../../components/analytics/BreakdownSection';

afterEach(() => {
  vi.useRealTimers();
});

describe('toCsv', () => {
  it('joins with ; and CRLF line endings', () => {
    const csv = toCsv(['a', 'b'], [['1', '2'], ['3', '4']]);
    expect(csv).toBe('a;b\r\n1;2\r\n3;4');
  });

  it('quotes and escapes fields containing ;', () => {
    const csv = toCsv(['h'], [['a;b']]);
    expect(csv).toBe('h\r\n"a;b"');
  });

  it('escapes quotes by doubling and quotes the field', () => {
    const csv = toCsv(['h'], [['say "hi"']]);
    expect(csv).toBe('h\r\n"say ""hi"""');
  });

  it('quotes fields containing newlines', () => {
    const csv = toCsv(['h'], [['line1\nline2']]);
    expect(csv).toBe('h\r\n"line1\nline2"');
  });

  it('leaves plain fields untouched (numbers included)', () => {
    const csv = toCsv(['m', 'v'], [['card', 12.5]]);
    expect(csv).toBe('m;v\r\ncard;12.5');
  });
});

describe('bucketDayHour', () => {
  it('returns a 7x24 zero grid for no transactions', () => {
    const grid = bucketDayHour([]);
    expect(grid).toHaveLength(7);
    grid.forEach(row => expect(row).toHaveLength(24));
    expect(grid.flat().every(v => v === 0)).toBe(true);
  });

  it('buckets by local day-of-week (0=Sunday) and hour, summing totals', () => {
    // 2024-01-07 was a Sunday; 14:00 local
    const grid = bucketDayHour([
      { createdAt: '2024-01-07T14:30:00', total: 10 },
      { createdAt: '2024-01-07T14:45:00', total: 5 },
      { createdAt: '2024-01-08T09:00:00', total: 3 }, // Monday
    ]);
    expect(grid[0][14]).toBe(15);
    expect(grid[1][9]).toBe(3);
    expect(grid[0][15]).toBe(0);
    expect(grid[6][14]).toBe(0);
  });
});

describe('rangeToParams', () => {
  it('today: same-day window at fake now', () => {
    vi.setSystemTime(new Date(2026, 10, 30, 15, 0, 0)); // Nov 30 2026, 15:00 local
    const p = rangeToParams('today', new Date());
    expect(p.startDate).toBe('2026-11-30');
    expect(p.endDate).toBe('2026-11-30');
  });

  it('week: goes back 7 days', () => {
    vi.setSystemTime(new Date(2026, 10, 30, 15, 0, 0));
    const p = rangeToParams('week', new Date());
    expect(p.startDate).toBe('2026-11-23');
    expect(p.endDate).toBe('2026-11-30');
  });

  it('custom: single-day window — both bounds are the selected date', () => {
    vi.setSystemTime(new Date(2026, 10, 30, 15, 0, 0));
    const p = rangeToParams('custom', new Date(2026, 0, 15));
    expect(p.startDate).toBe('2026-01-15');
    expect(p.endDate).toBe('2026-01-15');
  });
});
