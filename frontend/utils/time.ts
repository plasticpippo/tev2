

import type { Settings } from '@shared/types';

/**
 * Calculates the exact start time of the current business day.
 * The business day starts when the previous day ends, defined by businessDayEndHour.
 * For example, if businessDayEndHour is "05:00":
 *   - At 04:00 AM on Wednesday, we're still in Tuesday's business day
 *   - At 06:00 AM on Wednesday, we're in Wednesday's business day
 * It also considers the last manual day closure, returning whichever is more recent.
 * @param settings The application's settings object.
 * @returns A Date object representing the start of the current business day.
 */
export const getBusinessDayStart = (settings: Settings): Date => {
  const now = new Date();
  const [hours, minutes] = settings.businessDay.businessDayEndHour.split(':').map(Number);

  const todayAtEndHour = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);

  let mostRecentBusinessDayStart: Date;
  if (now >= todayAtEndHour) {
    // If we are at or after today's businessDayEndHour, the new business day started today at that time.
    mostRecentBusinessDayStart = todayAtEndHour;
  } else {
    // If we are before today's businessDayEndHour, we're still in the previous business day.
    // The current business day started yesterday at businessDayEndHour.
    const yesterdayAtEndHour = new Date(todayAtEndHour);
    yesterdayAtEndHour.setDate(yesterdayAtEndHour.getDate() - 1);
    mostRecentBusinessDayStart = yesterdayAtEndHour;
  }

  if (settings.businessDay.lastManualClose) {
    const lastManualCloseDate = new Date(settings.businessDay.lastManualClose);
    // Return the more recent of the two dates
    return lastManualCloseDate > mostRecentBusinessDayStart ? lastManualCloseDate : mostRecentBusinessDayStart;
  }

  return mostRecentBusinessDayStart;
};

const DEFAULT_BUSINESS_DAY_END_HOUR = '06:00';

const parseCutoff = (timeStr: string): { hours: number; minutes: number } => {
  const [hours, minutes] = (timeStr || DEFAULT_BUSINESS_DAY_END_HOUR).split(':').map(Number);
  return { hours: hours || 0, minutes: minutes || 0 };
};

/**
 * Returns the full window of the business day labelled by the given date.
 * The business day labelled D starts at businessDayEndHour on D and ends at
 * businessDayEndHour on the following day (exclusive).
 * Mirrors the backend getBusinessDayRange (backend/src/utils/businessDay.ts).
 * @param date A Date within the calendar day that labels the business day.
 * @param settings The application's settings object.
 * @returns The start (inclusive) and end (exclusive) of that business day.
 */
export const getBusinessDayRangeForDate = (date: Date, settings: Settings): { start: Date; end: Date } => {
  const { hours, minutes } = parseCutoff(settings.businessDay.businessDayEndHour);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
};

/**
 * Returns the calendar date that labels the business day currently in progress.
 * For example, with businessDayEndHour "06:00", at 02:00 on Wednesday the
 * current business day is still Tuesday's.
 * @param settings The application's settings object.
 * @param now The reference time (defaults to the current time).
 * @returns A Date at midnight of the labelling calendar day.
 */
export const getCurrentBusinessDayLabel = (settings: Settings, now: Date = new Date()): Date => {
  const { hours, minutes } = parseCutoff(settings.businessDay.businessDayEndHour);
  const todayAtEndHour = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
  const label = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now < todayAtEndHour) {
    label.setDate(label.getDate() - 1);
  }
  return label;
};

/**
 * Checks if a given date string falls within the current business day.
 * @param dateString The ISO date string to check.
 * @param businessDayStart The start date of the current business day.
 * @returns True if the date is on or after the business day start, false otherwise.
 */
export const isWithinBusinessDay = (dateString: string, businessDayStart: Date): boolean => {
    const date = new Date(dateString);
    return date >= businessDayStart;
};