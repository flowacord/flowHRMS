import { Alert } from 'react-native';
import { clock } from './route-api';
import { hoursMinutes } from './time';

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
