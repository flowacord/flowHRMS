import { Alert } from 'react-native';
import type { Status } from '../components/ui/StatusChip';
import type { OvertimeRow, OvertimeStatus, OvertimeSummaryRow } from './api-service';
import { clock } from './route-api';
import { hoursMinutes, todayKey } from './time';

/**
 * Overtime on the phone's check-in screens (spec 2026-12-05-overtime
 * §6.12): the Home card and the Attendance tab read it from here, so both
 * say the same as the web's check-in card (AttendanceActionCard).
 */

/**
 * Today's overtime (GET /api/v1/attendance/today `overtime`):
 * TodayOvertime in apps/web/src/lib/attendance/policy.ts. Times are ISO strings.
 */
export interface TodayOvertime {
  /** The company has overtime switched on. */
  enabled: boolean;
  /** A check-in now, from inside the work area, would start overtime. */
  canStart: boolean;
  /** An overtime visit is open. */
  running: boolean;
  /** From the automatic check-out to the day's cut-off. */
  window: { from: string; until: string } | null;
  request: {
    id: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    fromAt: string;
    toAt: string | null;
    insideMinutes: number | null;
    approvedMinutes: number | null;
  } | null;
  dayCountedBy: 'SHIFT' | 'HOURS';
  /** When this person's day ends; null before check-in. */
  personalEndAt: string | null;
  /** Hours-counted days only: regular hours reached the shift length or not. */
  dayStatus: 'FULL' | 'SHORT' | null;
}

export interface OvertimeCard {
  /** After the automatic check-out, a check-in now starts overtime: say "Start overtime". */
  canStart: boolean;
  /** When overtime counts from, for the confirm (ISO); null when it can't start. */
  from: string | null;
  /** "Overtime since 7:00 pm" while an overtime visit is open; else null. */
  sinceText: string | null;
  /** Full / Short once the day is checked out; never while it, or overtime, is open. */
  dayStatus: 'FULL' | 'SHORT' | null;
  /** "Overtime 2:30 · Waiting for approval", once overtime has ended; else null. */
  requestText: string | null;
}

const OVERTIME_STATUS_TEXT = {
  PENDING: 'Waiting for approval',
  APPROVED: 'Approved',
  REJECTED: 'Not approved',
} as const;

/** "Overtime 2:30 · Waiting for approval"; the minutes left out until they're worked out. */
export function overtimeRequestText(request: NonNullable<TodayOvertime['request']>): string {
  const minutes =
    request.status === 'APPROVED' ? request.approvedMinutes ?? request.insideMinutes : request.insideMinutes;
  const label = minutes != null ? `Overtime ${hoursMinutes(minutes)}` : 'Overtime';
  return `${label} · ${OVERTIME_STATUS_TEXT[request.status]}`;
}

/**
 * What a check-in card shows about overtime, from /attendance/today. As on
 * the web: overtime can start once the day is checked out and the server
 * says a check-in now would start it (it decides again at the tap).
 */
export function overtimeCard(today: {
  isCheckedIn?: boolean;
  isCompleted?: boolean;
  overtime?: TodayOvertime | null;
} | null | undefined): OvertimeCard {
  const overtime = today?.overtime ?? null;
  const checkedIn = Boolean(today?.isCheckedIn);
  const completed = Boolean(today?.isCompleted);
  const from = overtime?.window?.from ?? null;
  const canStart = completed && Boolean(overtime?.canStart) && from != null;
  const running = checkedIn && Boolean(overtime?.running);
  const since = overtime?.request?.fromAt ?? from;
  return {
    canStart,
    from: canStart ? from : null,
    sinceText: running && since ? `Overtime since ${clock(since)}` : null,
    dayStatus: completed && !overtime?.running ? overtime?.dayStatus ?? null : null,
    requestText: overtime?.request && !running ? overtimeRequestText(overtime.request) : null,
  };
}

/** The confirm before starting overtime; `onStart` runs the check-in. */
export function confirmStartOvertime(from: string, onStart: () => void): void {
  Alert.alert(
    'Start overtime',
    `Overtime counts from ${clock(from)} while you're at work. Your manager will be told.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Start overtime', onPress: onStart },
    ]
  );
}

/* ------------------------------------------------------------------------
 * The Overtime screen (app/overtime.tsx): the same words and rules as the
 * web's Attendance → Overtime page and its queue (OvertimeQueue.tsx).
 * --------------------------------------------------------------------- */

/** This month on the company's clock (IST), as YYYY-MM. */
export function currentMonth(): string {
  return todayKey().slice(0, 7);
}

/** A YYYY-MM month moved by whole months. */
export function shiftMonth(month: string, by: number): string {
  const d = new Date(`${month}-01T00:00:00.000Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
}

/** "December 2026". */
export function monthLabel(month: string): string {
  return new Date(`${month}-01T00:00:00.000Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The status chip, as on the web (overtimeStatusChip). */
export function overtimeStatusChip(status: OvertimeStatus): Status {
  if (status === 'APPROVED') return { key: 'approved', label: 'Approved', tone: 'success' };
  if (status === 'REJECTED') return { key: 'rejected', label: 'Rejected', tone: 'error' };
  return { key: 'pending-review', label: 'Pending review', tone: 'neutral' };
}

/** "7:00 pm – 9:30 pm", or "7:00 pm – Running". */
export function overtimeTimeRange(row: { fromAt: string; toAt: string | null }): string {
  return `${clock(row.fromAt)} – ${row.toAt ? clock(row.toAt) : 'Running'}`;
}

/** How long it lasted in whole minutes; null while it runs. */
export function overtimeLastedMinutes(row: { fromAt: string; toAt: string | null }): number | null {
  if (!row.toAt) return null;
  return Math.max(0, Math.floor((Date.parse(row.toAt) - Date.parse(row.fromAt)) / 60_000));
}

/** What approving fills in: the time inside, never more than it lasted (the server's own default). */
export function approvePrefill(row: Pick<OvertimeRow, 'fromAt' | 'toAt' | 'insideMinutes'>): number {
  const lasted = overtimeLastedMinutes(row);
  return lasted == null ? 0 : Math.min(row.insideMinutes ?? 0, lasted);
}

/**
 * Why the typed minutes can't be approved, or null. Whole minutes, at most
 * how long it lasted; the company's minimum is checked by the server,
 * which says so in its own words.
 */
export function approveMinutesError(text: string, lasted: number | null): string | null {
  if (lasted == null) return null;
  const minutes = Number(text);
  if (text.trim() !== '' && Number.isInteger(minutes) && minutes >= 0 && minutes <= lasted) return null;
  return `Enter whole minutes, up to the ${lasted} it lasted.`;
}

/** "2:30", "When it ends" (approved while running) or "—". */
export function approvedLabel(row: Pick<OvertimeRow, 'status' | 'approvedMinutes' | 'running'>): string {
  if (row.status === 'REJECTED') return '—';
  if (row.approvedMinutes != null) return hoursMinutes(row.approvedMinutes);
  return row.running ? 'When it ends' : '—';
}

/** "2:30" or "—". */
export function minutesLabel(minutes: number | null): string {
  return minutes == null ? '—' : hoursMinutes(minutes);
}

/** "₹1,42,800": whole rupees, Indian grouping, as the payroll screens show. */
export function rupees(value: number): string {
  return `₹${Math.round(value).toLocaleString('en-IN')}`;
}

/**
 * The month summary as CSV, the same file the web's "Download CSV" gives
 * (overtimeSummaryCsv in apps/web/src/lib/overtime/screens.ts): one line
 * per person, hours as h:mm, rupees as plain numbers. Cells are escaped,
 * and a name that looks like a formula is kept as text.
 */
export function overtimeSummaryCsv(rows: readonly OvertimeSummaryRow[]): string {
  const cell = (value: string | number) => {
    let text = String(value);
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = ['Employee', 'Code', 'Approved hours', 'Rate per hour', 'Amount', 'Pending'];
  return [
    header.map(cell).join(','),
    ...rows.map((r) =>
      [r.name, r.employeeCode ?? '', hoursMinutes(r.approvedMinutes), r.ratePerHour, r.amount, r.pending]
        .map(cell)
        .join(',')
    ),
  ].join('\r\n');
}

export function overtimeCsvFilename(month: string): string {
  return `overtime-${month}.csv`;
}
