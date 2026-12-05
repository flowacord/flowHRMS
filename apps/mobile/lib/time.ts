/**
 * FlowHRMS shows every time and date in India Standard Time, on every
 * screen, whatever the phone's own time zone is set to — the same clock the
 * website and the server use. Pass APP_TIME_ZONE to every date or time
 * format, and take "today" from todayKey(), never from new Date() alone.
 */
export const APP_TIME_ZONE = 'Asia/Kolkata';

/** IST is UTC+5:30 all year (India keeps no daylight saving). */
const IST_OFFSET_MS = 330 * 60_000;

/** The IST calendar day a moment falls on, as YYYY-MM-DD. */
export function dayKey(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Today in IST, as YYYY-MM-DD. */
export function todayKey(): string {
  return dayKey(new Date());
}

/** A YYYY-MM-DD day moved by whole days. */
export function addDays(key: string, days: number): string {
  return new Date(new Date(`${key}T00:00:00.000Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/** A duration in whole minutes as h:mm: 150 -> "2:30", 65 -> "1:05". */
export function hoursMinutes(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}
