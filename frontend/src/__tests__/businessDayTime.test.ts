import { describe, it, expect } from 'vitest';
import { getBusinessDayRangeForDate, getCurrentBusinessDayLabel } from '../../utils/time';
import type { Settings } from '../../../shared/types';

const makeSettings = (businessDayEndHour: string): Settings => ({
  tax: { mode: 'inclusive' },
  businessDay: {
    autoStartTime: '06:00',
    businessDayEndHour,
    lastManualClose: null,
    autoCloseEnabled: false,
  },
});

describe('getBusinessDayRangeForDate', () => {
  it('returns a window from the cutoff on the label day to the same time next day', () => {
    const { start, end } = getBusinessDayRangeForDate(new Date(2026, 7, 20), makeSettings('06:00'));

    expect(start.getFullYear()).toBe(2026);
    expect(start.getMonth()).toBe(7);
    expect(start.getDate()).toBe(20);
    expect(start.getHours()).toBe(6);
    expect(start.getMinutes()).toBe(0);

    expect(end.getFullYear()).toBe(2026);
    expect(end.getMonth()).toBe(7);
    expect(end.getDate()).toBe(21);
    expect(end.getHours()).toBe(6);
  });

  it('supports minute-level cutoffs', () => {
    const { start } = getBusinessDayRangeForDate(new Date(2026, 7, 20), makeSettings('05:30'));
    expect(start.getHours()).toBe(5);
    expect(start.getMinutes()).toBe(30);
  });

  it('rolls over month and year boundaries', () => {
    const monthRollover = getBusinessDayRangeForDate(new Date(2026, 0, 31), makeSettings('06:00'));
    expect(monthRollover.end.getMonth()).toBe(1);
    expect(monthRollover.end.getDate()).toBe(1);

    const yearRollover = getBusinessDayRangeForDate(new Date(2026, 11, 31), makeSettings('06:00'));
    expect(yearRollover.end.getFullYear()).toBe(2027);
    expect(yearRollover.end.getMonth()).toBe(0);
    expect(yearRollover.end.getDate()).toBe(1);
  });

  it('treats a midnight cutoff as a plain calendar day', () => {
    const { start, end } = getBusinessDayRangeForDate(new Date(2026, 7, 20), makeSettings('00:00'));
    expect(start.getHours()).toBe(0);
    expect(end.getDate()).toBe(21);
    expect(end.getHours()).toBe(0);
  });

  it('falls back to 06:00 when the setting is empty', () => {
    const { start } = getBusinessDayRangeForDate(new Date(2026, 7, 20), makeSettings(''));
    expect(start.getHours()).toBe(6);
  });

  it('uses the wall-clock window regardless of the time-of-day of the label date', () => {
    // Only the calendar day of the input matters, not its time.
    const fromMorning = getBusinessDayRangeForDate(new Date(2026, 7, 20, 9, 15), makeSettings('06:00'));
    const fromNight = getBusinessDayRangeForDate(new Date(2026, 7, 20, 23, 45), makeSettings('06:00'));
    expect(fromMorning.start.getTime()).toBe(new Date(2026, 7, 20, 6, 0, 0, 0).getTime());
    expect(fromNight.start.getTime()).toBe(new Date(2026, 7, 20, 6, 0, 0, 0).getTime());
  });
});

describe('getCurrentBusinessDayLabel', () => {
  it('labels the day after the cutoff with the same calendar date', () => {
    expect(getCurrentBusinessDayLabel(makeSettings('06:00'), new Date(2026, 7, 21, 15, 0)).getDate()).toBe(21);
  });

  it('labels early-morning times with the previous calendar date', () => {
    const label = getCurrentBusinessDayLabel(makeSettings('06:00'), new Date(2026, 7, 21, 2, 0));
    expect(label.getDate()).toBe(20);
  });

  it('treats the exact cutoff time as the start of the new business day', () => {
    expect(getCurrentBusinessDayLabel(makeSettings('06:00'), new Date(2026, 7, 21, 6, 0)).getDate()).toBe(21);
  });

  it('handles labels crossing a month boundary', () => {
    const label = getCurrentBusinessDayLabel(makeSettings('06:00'), new Date(2026, 8, 1, 1, 0));
    expect(label.getMonth()).toBe(7);
    expect(label.getDate()).toBe(31);
  });
});
