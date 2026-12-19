/**
 * Timezone helpers. Times are interpreted in the property's timezone and stored as UTC instants
 * (plan §5.2). Uses Intl only, so no timezone database dependency is needed.
 */

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-4]):[0-5]\d$/;

export const isValidTimeZone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
};

/** Offset of `timeZone` from UTC at `instant`, in minutes (e.g. +330 for Asia/Kolkata). */
export const tzOffsetMinutes = (instant: Date, timeZone: string): number => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(instant).map((p) => [p.type, p.value])
  );
  const wallAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
};

/**
 * The UTC instant of wall-clock `date` + `time` in `timeZone`.
 * `time` may be "24:00", meaning midnight at the end of `date`.
 */
export const zonedToUtc = (date: string, time: string, timeZone: string = DEFAULT_TIMEZONE): Date => {
  if (!DATE_RE.test(date)) throw new Error(`Invalid date "${date}" (expected YYYY-MM-DD)`);
  if (!TIME_RE.test(time)) throw new Error(`Invalid time "${time}" (expected HH:MM)`);
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wallAsUtc = Date.UTC(y, m - 1, d, hh, mm);

  // Two passes handle DST transitions where the offset differs before/after the wall time.
  let offset = tzOffsetMinutes(new Date(wallAsUtc), timeZone);
  let result = wallAsUtc - offset * 60000;
  const corrected = tzOffsetMinutes(new Date(result), timeZone);
  if (corrected !== offset) {
    offset = corrected;
    result = wallAsUtc - offset * 60000;
  }
  return new Date(result);
};

/** Calendar date ("YYYY-MM-DD") of `instant` in `timeZone`. */
export const zonedDateString = (instant: Date, timeZone: string = DEFAULT_TIMEZONE): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);

/** Wall-clock time ("HH:MM") of `instant` in `timeZone`. */
export const zonedTimeString = (instant: Date, timeZone: string = DEFAULT_TIMEZONE): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant);

/** Adds whole days to a "YYYY-MM-DD" date string. */
export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** [start, end) UTC instants covering calendar day `date` in `timeZone`. */
export const zonedDayRange = (date: string, timeZone: string = DEFAULT_TIMEZONE): { start: Date; end: Date } => ({
  start: zonedToUtc(date, '00:00', timeZone),
  end: zonedToUtc(addDays(date, 1), '00:00', timeZone),
});
