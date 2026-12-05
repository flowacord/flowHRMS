/**
 * What the overtime and attendance screens show — pure, no I/O (spec
 * 2026-12-05-overtime-design §6.10–§6.12). The pages and the CSV export
 * read the month, the chips and the CSV from here, so the web screens and
 * the download cannot disagree.
 */

import { toCsv } from "@/lib/csv";
import { STATUS, type Status } from "@/lib/status";
import {
  closedDayMinutes,
  formatClockTime,
  formatDuration,
  workDateInTimezone,
  type AttendanceSnapshot,
  type DayCountedBy,
  type WorkedPunch,
} from "@/lib/attendance/policy";
import { storedOutsideAreaMinutes } from "@/lib/route/analyse";
import { dayStatus, shiftLengthMinutes } from "./policy";

/* ------------------------------------------------------------------------
 * The month
 * --------------------------------------------------------------------- */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * The month a screen shows: `?month=YYYY-MM` when it is a real month that
 * has started, otherwise the current month on the company's clock. A
 * wrong value in the URL never breaks the page.
 */
export function resolveMonth(
  param: string | string[] | null | undefined,
  now: Date,
  timezone: string,
): string {
  const current = workDateInTimezone(now, timezone).toISOString().slice(0, 7);
  const value = Array.isArray(param) ? param[0] : param;
  if (!value || !MONTH.test(value)) return current;
  return value <= current ? value : current;
}

/** "December 2026". */
export function monthLabel(month: string): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00.000Z`),
  );
}

/** The twelve months up to `current`, newest first, plus `selected` if it is older. */
export function monthOptions(current: string, selected?: string): Array<{ value: string; label: string }> {
  const options = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(`${current}-01T00:00:00.000Z`);
    d.setUTCMonth(d.getUTCMonth() - i);
    const value = d.toISOString().slice(0, 7);
    return { value, label: monthLabel(value) };
  });
  if (selected && !options.some((o) => o.value === selected)) {
    options.push({ value: selected, label: monthLabel(selected) });
  }
  return options;
}

/* ------------------------------------------------------------------------
 * Day chips (admin and employee day lists)
 * --------------------------------------------------------------------- */

/**
 * A day's minutes outside the work area during the normal shift, only
 * when they went over the company's limit (§6.11); null when the limit
 * is 0 (off), the minutes were not worked out, or they are within it.
 * The web chip below and the phone's team roster both read this.
 */
export function outsideAreaOverLimit(routeSummary: unknown, alertMinutes: number): number | null {
  const minutes = storedOutsideAreaMinutes(routeSummary);
  if (minutes == null || alertMinutes <= 0 || minutes <= alertMinutes) return null;
  return minutes;
}

/**
 * "Outside area 1:05" for a day whose time outside the work area during
 * the normal shift went over the company's limit (§6.11). Admin screens
 * only.
 */
export function outsideAreaChip(routeSummary: unknown, alertMinutes: number): Status | null {
  const minutes = outsideAreaOverLimit(routeSummary, alertMinutes);
  if (minutes == null) return null;
  return { key: "outside-area-time", label: `Outside area ${formatDuration(minutes)}`, tone: "warning" };
}

/**
 * FULL or SHORT for a finished day when days are counted by hours (§6.10).
 * Null until the day is checked out — including while overtime runs, when
 * the regular hours aren't shown either — and when days follow the shift.
 * The shift is the one recorded with the check-in, as the automatic
 * check-out reads it, else `fallbackShift`.
 */
export function closedDayStatus(input: {
  dayCountedBy: DayCountedBy;
  record: {
    checkInAt: Date | null;
    checkOutAt: Date | null;
    punches?: readonly WorkedPunch[] | null;
    policySnapshot: unknown;
  };
  fallbackShift: { startMinutes: number; endMinutes: number };
}): "FULL" | "SHORT" | null {
  if (input.dayCountedBy !== "HOURS") return null;
  const worked = closedDayMinutes(input.record);
  if (worked == null) return null;
  const shift =
    (input.record.policySnapshot as AttendanceSnapshot | null | undefined)?.shift ?? input.fallbackShift;
  return dayStatus({
    dayCountedBy: input.dayCountedBy,
    regularWorkedMinutes: worked,
    shiftLength: shiftLengthMinutes(shift),
  });
}

/**
 * The note on an hours-counted day that started late but still reached
 * Full (§6.10, §6.12): the late time was made up. Null otherwise.
 */
export function lateMadeUpNote(lateMinutes: number, status: "FULL" | "SHORT" | null): string | null {
  if (status !== "FULL" || !(lateMinutes > 0)) return null;
  return `Late by ${lateMinutes} min — made up by working longer.`;
}

export function dayStatusChip(status: "FULL" | "SHORT"): Status {
  return status === "FULL"
    ? { key: "day-full", label: "Full", tone: "success" }
    : { key: "day-short", label: "Short", tone: "warning" };
}

/* ------------------------------------------------------------------------
 * Overtime rows
 * --------------------------------------------------------------------- */

export function overtimeStatusChip(status: "PENDING" | "APPROVED" | "REJECTED"): Status {
  if (status === "APPROVED") return STATUS.approved;
  if (status === "REJECTED") return STATUS.rejected;
  return STATUS.pendingReview;
}

/** "7:00 pm – 9:30 pm", or "7:00 pm – Running", in the company's timezone. */
export function overtimeTimeRange(row: { fromAt: string; toAt: string | null }, timezone: string): string {
  const from = formatClockTime(new Date(row.fromAt), timezone);
  return `${from} – ${row.toAt ? formatClockTime(new Date(row.toAt), timezone) : "Running"}`;
}

/** How long it lasted in whole minutes; null while it runs. */
export function overtimeLastedMinutes(row: { fromAt: string; toAt: string | null }): number | null {
  if (!row.toAt) return null;
  return Math.max(0, Math.floor((Date.parse(row.toAt) - Date.parse(row.fromAt)) / 60_000));
}

/**
 * Does this request still need something done before payroll — a decision
 * (PENDING), or minutes on one approved while it ran? Such requests are
 * shown in "Waiting" whatever month they began in.
 */
export function overtimeNeedsAction(row: { status: "PENDING" | "APPROVED" | "REJECTED"; approvedMinutes: number | null }): boolean {
  return row.status === "PENDING" || (row.status === "APPROVED" && row.approvedMinutes == null);
}

/** "Fri, 4 Dec" for a stored work date (date-only, so read in UTC). */
export function overtimeDayLabel(workDate: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${workDate}T00:00:00.000Z`));
}

/** The admin Overtime page (Attendance → Overtime). */
export const OVERTIME_ADMIN_PAGE = "/admin/attendance/overtime";

/**
 * Where an approver's tile and notification for one overtime request
 * lead: the admin Overtime page for those with admin access, otherwise
 * the Team overtime section of their own Attendance page — a Team Leader
 * or an Employee who heads a department has no admin area to open.
 */
export function overtimeHref(requestId: string, adminAccess: boolean): string {
  return adminAccess
    ? `${OVERTIME_ADMIN_PAGE}?request=${requestId}`
    : `/attendance?overtime=${requestId}#team-overtime`;
}

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A `?request=` / `?overtime=` value worth looking up (a request id), else null. */
export function readOvertimeRequestParam(value: string | string[] | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === "string" && REQUEST_ID.test(v) ? v : null;
}

/* ------------------------------------------------------------------------
 * CSV export
 * --------------------------------------------------------------------- */

export const OVERTIME_CSV_HEADERS = [
  "Employee",
  "Code",
  "Approved hours",
  "Rate per hour",
  "Amount",
  "Pending",
];

export interface OvertimeSummaryCsvRow {
  name: string;
  employeeCode: string | null;
  approvedMinutes: number;
  ratePerHour: number;
  amount: number;
  pending: number;
}

/**
 * The month summary as CSV: one line per person, hours as h:mm, rupees as
 * plain numbers so a spreadsheet can add them up. Cells are escaped and a
 * name that looks like a formula is kept as text (lib/csv.ts).
 */
export function overtimeSummaryCsv(rows: readonly OvertimeSummaryCsvRow[]): string {
  return toCsv(
    OVERTIME_CSV_HEADERS,
    rows.map((r) => [
      r.name,
      r.employeeCode ?? "",
      formatDuration(r.approvedMinutes),
      r.ratePerHour,
      r.amount,
      r.pending,
    ]),
  );
}

export function overtimeCsvFilename(month: string): string {
  return `overtime-${month}.csv`;
}
