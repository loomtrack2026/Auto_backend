// India has no DST, so Asia/Kolkata is a fixed +05:30 offset. Using the constant
// keeps this free of ICU/timezone-database differences between environments.
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Shift a UTC instant so that its UTC fields read as IST wall-clock time. */
const toIstWall = (date) => new Date(date.getTime() + IST_OFFSET_MS);

export function istHour(date = new Date()) {
  return toIstWall(date).getUTCHours();
}

export function istStartOfDay(date = new Date()) {
  const wall = toIstWall(date);
  wall.setUTCHours(0, 0, 0, 0);
  return new Date(wall.getTime() - IST_OFFSET_MS);
}

export function istStartOfMonth(date = new Date()) {
  const wall = toIstWall(date);
  wall.setUTCDate(1);
  wall.setUTCHours(0, 0, 0, 0);
  return new Date(wall.getTime() - IST_OFFSET_MS);
}

/** "YYYY-MM-DD" in IST. */
export function istDateString(date = new Date()) {
  return toIstWall(date).toISOString().slice(0, 10);
}

/** Today's date in IST as a UTC-midnight Date (for comparing against date-only fields). */
export function istToday() {
  return new Date(`${istDateString()}T00:00:00.000Z`);
}

export const addDays = (date, days) => new Date(date.getTime() + days * 86_400_000);
export const addSeconds = (date, seconds) => new Date(date.getTime() + seconds * 1000);

/** Parse "YYYY-MM-DD" into a UTC-midnight Date; returns null when invalid. */
export function parseDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  return date;
}

export const dateOnly = (date) => (date ? new Date(date).toISOString().slice(0, 10) : null);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
