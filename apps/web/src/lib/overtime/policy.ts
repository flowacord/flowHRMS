/**
 * Overtime rules — pure functions, no I/O (spec 2026-12-05-overtime-design
 * §6.1, §6.2, §6.4, §6.7).
 *
 * The working-day primitives (shift length, personal end, the last
 * check-out cut-off) live in attendance/policy.ts, because auto check-out
 * uses them too; they are re-exported here so overtime callers have one
 * place to import from, and so the two modules never import each other.
 */

import {
  MAX_AUTO_CHECK_OUT_DELAY_MINUTES,
  cutoffAfter,
  distanceMetres,
  formatClockTime,
  formatDuration,
  isAutoCheckedOut,
  isVisitStale,
  nextAutoCheckOutPolicy,
  personalEnd,
  shiftLengthMinutes,
  workedMinutes,
  type DayCountedBy,
  type LocationOutcome,
  type TodayOvertime,
  type WorkedPunch,
} from "@/lib/attendance/policy";
import { formatShiftRange } from "@/lib/attendance/shifts";

export {
  cutoffAfter,
  personalEnd,
  shiftLengthMinutes,
  type DayCountedBy,
} from "@/lib/attendance/policy";

/* ------------------------------------------------------------------------
 * Settings (§6.1)
 * --------------------------------------------------------------------- */

/** The working-hours and overtime part of the attendance policy. */
export interface WorkPolicy {
  autoCheckOut: boolean;
  autoCheckOutAfterMinutes: number;
  autoCheckOutSince: string | null;
  lastCheckOutMinutes: number | null;
  dayCountedBy: DayCountedBy;
  overtimeEnabled: boolean;
  overtimeMinimumMinutes: number;
  overtimeReminderMinutes: number;
  overtimeRatePerHour: number;
  outsideAlertMinutes: number;
}

/** Defaults keep today's behaviour: no overtime, days counted by the shift. */
export const WORK_POLICY_DEFAULTS: WorkPolicy = {
  autoCheckOut: false,
  autoCheckOutAfterMinutes: 0,
  autoCheckOutSince: null,
  lastCheckOutMinutes: null,
  dayCountedBy: "SHIFT",
  overtimeEnabled: false,
  overtimeMinimumMinutes: 30,
  overtimeReminderMinutes: 30,
  overtimeRatePerHour: 0,
  outsideAlertMinutes: 30,
};

export const OVERTIME_MINIMUM_MAX_MINUTES = 240;
export const OVERTIME_REMINDER_MIN_MINUTES = 5;
export const OVERTIME_REMINDER_MAX_MINUTES = 120;
export const OVERTIME_RATE_MAX = 100_000;
export const OUTSIDE_ALERT_MAX_MINUTES = 480;
export const LAST_CHECK_OUT_MAX_MINUTES = 1439;

function clampNumber(value: unknown, fallback: number, min: number, max: number, whole = true): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const n = whole ? Math.round(value) : value;
  return Math.min(max, Math.max(min, n));
}

/**
 * Read the working-hours and overtime fields from the stored attendance
 * policy JSON. Other keys in it (radius, grace, …) are ignored; a missing
 * or invalid field takes its default and a number out of range is clamped.
 */
export function readWorkPolicy(value: unknown): WorkPolicy {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const d = WORK_POLICY_DEFAULTS;
  return {
    autoCheckOut: typeof raw.autoCheckOut === "boolean" ? raw.autoCheckOut : d.autoCheckOut,
    autoCheckOutAfterMinutes: clampNumber(
      raw.autoCheckOutAfterMinutes,
      d.autoCheckOutAfterMinutes,
      0,
      MAX_AUTO_CHECK_OUT_DELAY_MINUTES,
    ),
    autoCheckOutSince:
      typeof raw.autoCheckOutSince === "string" ? raw.autoCheckOutSince : d.autoCheckOutSince,
    lastCheckOutMinutes:
      typeof raw.lastCheckOutMinutes === "number" && Number.isFinite(raw.lastCheckOutMinutes)
        ? clampNumber(raw.lastCheckOutMinutes, 0, 0, LAST_CHECK_OUT_MAX_MINUTES)
        : null,
    dayCountedBy: raw.dayCountedBy === "HOURS" ? "HOURS" : "SHIFT",
    overtimeEnabled:
      typeof raw.overtimeEnabled === "boolean" ? raw.overtimeEnabled : d.overtimeEnabled,
    overtimeMinimumMinutes: clampNumber(
      raw.overtimeMinimumMinutes,
      d.overtimeMinimumMinutes,
      0,
      OVERTIME_MINIMUM_MAX_MINUTES,
    ),
    overtimeReminderMinutes: clampNumber(
      raw.overtimeReminderMinutes,
      d.overtimeReminderMinutes,
      OVERTIME_REMINDER_MIN_MINUTES,
      OVERTIME_REMINDER_MAX_MINUTES,
    ),
    overtimeRatePerHour: clampNumber(
      raw.overtimeRatePerHour,
      d.overtimeRatePerHour,
      0,
      OVERTIME_RATE_MAX,
      false,
    ),
    outsideAlertMinutes: clampNumber(
      raw.outsideAlertMinutes,
      d.outsideAlertMinutes,
      0,
      OUTSIDE_ALERT_MAX_MINUTES,
    ),
  };
}

/** Why a policy can't be saved, in plain words; null when it can. */
export function workPolicyRefusal(next: WorkPolicy, opts: { geofenceOn: boolean }): string | null {
  if (next.overtimeEnabled) {
    if (!opts.geofenceOn) {
      return "Overtime needs the Permitted-area check switched on in Module Management.";
    }
    if (!next.autoCheckOut) return "Overtime needs Auto check-out switched on.";
    if (next.lastCheckOutMinutes == null) return "Set a last check-out time to use overtime.";
  }
  if (next.lastCheckOutMinutes != null && !next.autoCheckOut) {
    return "The last check-out time works with Auto check-out. Switch it on first.";
  }
  return null;
}

/** The fields a settings writer may send; anything left out is kept as stored. */
export interface AttendancePolicyPatch {
  graceMinutes?: number;
  radiusM?: number;
  requireReasonOutsideArea?: boolean;
  autoCheckOut?: boolean;
  autoCheckOutAfterMinutes?: number;
  /** null switches the last check-out time off. */
  lastCheckOutMinutes?: number | null;
  dayCountedBy?: DayCountedBy;
  overtimeEnabled?: boolean;
  overtimeMinimumMinutes?: number;
  overtimeReminderMinutes?: number;
  overtimeRatePerHour?: number;
  outsideAlertMinutes?: number;
}

/**
 * The attendance policy to store: everything already stored (radius, grace,
 * …) with only the fields the writer sent changed. Every writer goes
 * through this, so saving one form never wipes another form's fields.
 * `autoCheckOutSince` follows nextAutoCheckOutPolicy.
 */
export function mergeAttendancePolicy(
  previous: Record<string, unknown> | null | undefined,
  patch: AttendancePolicyPatch,
  now: Date,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(previous ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) merged[key] = value;
  }
  const prev = readWorkPolicy(previous);
  return {
    ...merged,
    ...nextAutoCheckOutPolicy(
      {
        autoCheckOut: prev.autoCheckOut,
        autoCheckOutAfterMinutes: prev.autoCheckOutAfterMinutes,
        autoCheckOutSince: prev.autoCheckOutSince,
      },
      {
        autoCheckOut: patch.autoCheckOut ?? prev.autoCheckOut,
        autoCheckOutAfterMinutes: patch.autoCheckOutAfterMinutes ?? prev.autoCheckOutAfterMinutes,
      },
      now,
    ),
  };
}

/**
 * Overtime is on only while the company's Permitted-area check
 * (`ATTENDANCE.geofence`) is on too: without it nothing can say the person
 * is at work. Stored "on" with the check later switched off behaves as
 * off everywhere — check-in, today's card, the after-hours watch and its
 * reminder — so check-ins work as they did before overtime.
 */
export function overtimeIsOn(policy: WorkPolicy, geofenceOn: boolean): boolean {
  return policy.overtimeEnabled && geofenceOn;
}

/**
 * When this person's day ends, as the screens say it: their personal end
 * (personalEnd), but never later than the day's cut-off — the company's
 * last check-out time ends the day there (auto check-out caps it the same
 * way). Used by the late check-in message on web and phone and the card.
 */
export function dayEndsAt(input: {
  checkInAt: Date;
  shift: { startMinutes: number; endMinutes: number };
  timezone: string;
  policy: Pick<WorkPolicy, "dayCountedBy" | "autoCheckOut" | "lastCheckOutMinutes">;
}): Date {
  const { checkInAt, shift, timezone, policy } = input;
  const end = personalEnd({ checkInAt, shift, timezone, dayCountedBy: policy.dayCountedBy });
  if (!policy.autoCheckOut) return end;
  const cutoff = cutoffAfter({ after: checkInAt, checkInAt, lastCheckOutMinutes: policy.lastCheckOutMinutes, timezone });
  return cutoff && cutoff < end ? cutoff : end;
}

/** A shift as the settings check reads it. */
export interface ShiftSpan {
  name: string;
  startMinutes: number;
  endMinutes: number;
}

/**
 * Is this time of day strictly inside the shift, overnight shifts
 * included? 22:00–06:00 holds 23:00 and 02:00; 10:00–19:00 holds 12:00
 * but not 19:00 or 01:00.
 */
export function timeInsideShift(minutes: number, shift: ShiftSpan): boolean {
  const offset = (((minutes - shift.startMinutes) % 1440) + 1440) % 1440;
  return offset > 0 && offset < shiftLengthMinutes(shift);
}

export const OVERTIME_RUNNING_REFUSAL = "Someone is working overtime right now. Try again after it ends.";

/**
 * Does this save switch overtime off, clear the last check-out time or
 * switch Auto check-out off? Each would leave an open overtime visit with
 * no end, so the writers refuse them while one is open.
 */
export function turnsOvertimeOff(patch: AttendancePolicyPatch, previous: WorkPolicy): boolean {
  return (
    (patch.overtimeEnabled === false && previous.overtimeEnabled) ||
    (patch.lastCheckOutMinutes === null && previous.lastCheckOutMinutes != null) ||
    (patch.autoCheckOut === false && previous.autoCheckOut)
  );
}

/**
 * Why a settings save can't go ahead, for writers that merge a patch onto
 * the stored policy (`previous`).
 *
 * - While someone's overtime is open (`overtimeRunning`), overtime can't
 *   be switched off, the last check-out time cleared or Auto check-out
 *   switched off.
 * - Switching Auto check-out off while overtime or a last check-out time
 *   is still set gets its own message.
 * - A last check-out time sent by the writer must fall outside every
 *   shift of the company (`shifts`), or it would cut those shifts short.
 * - `geofenceOn` only matters when the patch switches overtime on (it was
 *   off), so callers resolve it only then (pass true otherwise): a later
 *   loss of the Permitted-area check never blocks other saves, and
 *   re-saving with overtime still on is not a new switch-on.
 */
export function attendanceSaveRefusal(
  patch: AttendancePolicyPatch,
  merged: WorkPolicy,
  opts: {
    geofenceOn: boolean;
    previous: WorkPolicy;
    shifts: readonly ShiftSpan[];
    overtimeRunning: boolean;
  },
): string | null {
  if (opts.overtimeRunning && turnsOvertimeOff(patch, opts.previous)) return OVERTIME_RUNNING_REFUSAL;
  if (patch.autoCheckOut === false && (merged.overtimeEnabled || merged.lastCheckOutMinutes != null)) {
    return "To switch Auto check-out off, first turn off Overtime and clear the last check-out time in Overtime and working hours.";
  }
  if (typeof patch.lastCheckOutMinutes === "number" && merged.lastCheckOutMinutes != null) {
    const at = merged.lastCheckOutMinutes;
    const shift = opts.shifts.find((s) => timeInsideShift(at, s));
    if (shift) {
      // "the Night shift", but "the General shift", not "the General shift shift".
      const label = /\bshift$/i.test(shift.name.trim()) ? shift.name.trim() : `${shift.name.trim()} shift`;
      return `The last check-out time falls inside the ${label} (${formatShiftRange(shift.startMinutes, shift.endMinutes)}). Pick a time outside every shift.`;
    }
  }
  return workPolicyRefusal(merged, {
    geofenceOn: switchesOvertimeOn(patch, opts.previous) ? opts.geofenceOn : true,
  });
}

/** Does this save switch overtime on (it was off)? Only then is the Permitted-area check asked. */
export function switchesOvertimeOn(patch: AttendancePolicyPatch, previous: WorkPolicy): boolean {
  return patch.overtimeEnabled === true && !previous.overtimeEnabled;
}

/* ------------------------------------------------------------------------
 * Starting overtime (§6.4)
 * --------------------------------------------------------------------- */

/**
 * When overtime may run after an auto check-out: from the auto check-out
 * to the visit's cut-off (the last check-out time after the day's first
 * check-in). Null when overtime is off or there is no room for it.
 */
export function overtimeWindow(input: {
  autoCheckOutAt: Date;
  checkInAt: Date;
  policy: WorkPolicy;
  timezone: string;
}): { from: Date; until: Date } | null {
  const { autoCheckOutAt, checkInAt, policy, timezone } = input;
  if (!policy.overtimeEnabled) return null;
  const until = cutoffAfter({
    after: checkInAt,
    checkInAt,
    lastCheckOutMinutes: policy.lastCheckOutMinutes,
    timezone,
  });
  if (!until || until <= autoCheckOutAt) return null;
  return { from: autoCheckOutAt, until };
}

export type OvertimeIntent =
  | { kind: "none" }
  | { kind: "start"; from: Date; until: Date }
  | { kind: "refuse"; error: string };

/**
 * What a check-in tap means for overtime. "none" leaves the existing
 * check-in behaviour untouched.
 */
export function overtimeIntent(input: {
  policy: WorkPolicy;
  roleKey: string;
  dayClosedByAuto: boolean;
  window: { from: Date; until: Date } | null;
  hasOvertime: boolean;
  now: Date;
  outcome: LocationOutcome;
}): OvertimeIntent {
  const { policy, roleKey, dayClosedByAuto, window, hasOvertime, now, outcome } = input;
  if (!policy.overtimeEnabled || roleKey === "OWNER" || !dayClosedByAuto || !window) {
    return { kind: "none" };
  }
  if (hasOvertime) {
    return {
      kind: "refuse",
      error: "You've already done overtime today. Ask your manager if you worked again.",
    };
  }
  if (now >= window.until) {
    return {
      kind: "refuse",
      error: "The last check-out time has passed, so overtime can't start now.",
    };
  }
  if (now < window.from) return { kind: "none" };
  if (outcome !== "INSIDE") {
    return {
      kind: "refuse",
      error: "You're not inside the work area, so overtime can't start.",
    };
  }
  return { kind: "start", from: window.from, until: window.until };
}

/** The parts of a day's attendance record the overtime decision reads. */
export interface OvertimeDayRecord {
  /** The day's first check-in. */
  checkInAt: Date | null;
  checkOutAt: Date | null;
  policySnapshot?: unknown;
}

/**
 * The one decision a check-in tap takes about overtime, on the web
 * (checkInAction) and the phone (POST /api/v1/attendance/punch) alike, so
 * the two cannot disagree. The day must have been closed by the automatic
 * check-out; the window runs from that check-out to the day's cut-off.
 */
export function resolveOvertimeAtCheckIn(input: {
  policy: WorkPolicy;
  /** The Permitted-area check: overtime is off without it (overtimeIsOn). */
  geofenceOn: boolean;
  roleKey: string;
  /** The working day's record, as it stands before this tap; null on a first check-in. */
  record: OvertimeDayRecord | null;
  hasOvertime: boolean;
  outcome: LocationOutcome;
  now: Date;
  timezone: string;
}): { intent: OvertimeIntent; window: { from: Date; until: Date } | null } {
  const { record, timezone } = input;
  const policy = overtimeIsOn(input.policy, input.geofenceOn)
    ? input.policy
    : { ...input.policy, overtimeEnabled: false };
  const dayClosedByAuto =
    record != null && record.checkInAt != null && isAutoCheckedOut(record);
  const window =
    dayClosedByAuto && record.checkInAt && record.checkOutAt
      ? overtimeWindow({
          autoCheckOutAt: record.checkOutAt,
          checkInAt: record.checkInAt,
          policy,
          timezone,
        })
      : null;
  const intent = overtimeIntent({
    policy,
    roleKey: input.roleKey,
    dayClosedByAuto,
    window,
    hasOvertime: input.hasOvertime,
    now: input.now,
    outcome: input.outcome,
  });
  return { intent, window };
}

/**
 * May an earlier working day still hold this tap's overtime? Only when
 * today has no check-in yet, or today was closed by the person (not by the
 * automatic check-out, and not still open). Then a day whose cut-off is
 * past midnight — or a night shift's — is looked at (carriesOvertimeNow).
 */
export function earlierDayMayCarryOvertime(today: OvertimeDayRecord | null): boolean {
  if (!today?.checkInAt) return true;
  return today.checkOutAt != null && !isAutoCheckedOut(today);
}

/**
 * Does this earlier day still own the overtime at `now`? Yes while its
 * overtime visit is open, or while it was closed by the automatic
 * check-out and `now` is inside its overtime window (from the automatic
 * check-out to the cut-off after the day's first check-in). So at 00:15,
 * with a 01:00 cut-off, yesterday's day can still start — or end — its
 * overtime instead of a new day being opened.
 */
export function carriesOvertimeNow(input: {
  record: OvertimeDayRecord & { punches: ReadonlyArray<{ kind?: string; checkInAt: Date; checkOutAt: Date | null }> };
  policy: WorkPolicy;
  timezone: string;
  now: Date;
}): boolean {
  const { record, policy, timezone, now } = input;
  if (
    record.punches.some((p) => p.kind === "OVERTIME" && !p.checkOutAt && !isVisitStale(p.checkInAt, now))
  ) {
    return true;
  }
  if (!record.checkInAt || !record.checkOutAt || !isAutoCheckedOut(record)) return false;
  const window = overtimeWindow({
    autoCheckOutAt: record.checkOutAt,
    checkInAt: record.checkInAt,
    policy,
    timezone,
  });
  return window != null && now >= window.from && now < window.until;
}

/** A day's overtime request, as todayOvertime reads it. */
export interface OvertimeRequestState {
  id: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  fromAt: Date;
  toAt: Date | null;
  insideMinutes: number | null;
  approvedMinutes: number | null;
}

/**
 * Today's overtime for the check-in card and the phone. `canStart` asks
 * the check-in decision as if the person were inside the work area now:
 * the location is only known at the tap, which may still be refused.
 */
export function todayOvertime(input: {
  policy: WorkPolicy;
  /** The Permitted-area check: overtime is off without it (overtimeIsOn). */
  geofenceOn: boolean;
  roleKey: string;
  record: (OvertimeDayRecord & { punches: readonly WorkedPunch[] }) | null;
  request: OvertimeRequestState | null;
  shift: { startMinutes: number; endMinutes: number };
  timezone: string;
  now: Date;
}): TodayOvertime {
  const { policy, record, request, shift, timezone, now } = input;
  const resolved = resolveOvertimeAtCheckIn({
    policy,
    geofenceOn: input.geofenceOn,
    roleKey: input.roleKey,
    record,
    hasOvertime: request != null,
    outcome: "INSIDE",
    now,
    timezone,
  });

  // Once started, the window is the request's: the day is open again, so
  // the automatic check-out is no longer on the record.
  let window = resolved.window;
  if (request && record?.checkInAt) {
    const until = cutoffAfter({
      after: record.checkInAt,
      checkInAt: record.checkInAt,
      lastCheckOutMinutes: policy.lastCheckOutMinutes,
      timezone,
    });
    window = until ? { from: request.fromAt, until } : null;
  }

  const punches = record?.punches ?? [];
  const checkInAt = record?.checkInAt ?? null;
  return {
    enabled: overtimeIsOn(policy, input.geofenceOn),
    canStart: resolved.intent.kind === "start",
    running: punches.some((p) => p.kind === "OVERTIME" && !p.checkOutAt),
    window: window ? { from: window.from.toISOString(), until: window.until.toISOString() } : null,
    request: request
      ? {
          id: request.id,
          status: request.status,
          fromAt: request.fromAt.toISOString(),
          toAt: request.toAt?.toISOString() ?? null,
          insideMinutes: request.insideMinutes,
          approvedMinutes: request.approvedMinutes,
        }
      : null,
    dayCountedBy: policy.dayCountedBy,
    personalEndAt: checkInAt ? dayEndsAt({ checkInAt, shift, timezone, policy }).toISOString() : null,
    dayStatus: checkInAt
      ? dayStatus({
          dayCountedBy: policy.dayCountedBy,
          regularWorkedMinutes: workedMinutes(punches, now),
          shiftLength: shiftLengthMinutes(shift),
        })
      : null,
  };
}

/** What the person is told when overtime starts (web and phone). */
export function overtimeStartedText(at: Date, timezone: string): { message: string; detail: string } {
  return {
    message: `Overtime started at ${formatClockTime(at, timezone)}`,
    detail: "Your manager has been told. Check out when you finish.",
  };
}

/**
 * What the person is told when they check out of overtime. Null `finished`
 * means the minutes could not be worked out just now; the visit itself is
 * closed, so it is still a check-out.
 */
export function overtimeEndedText(
  at: Date,
  timezone: string,
  finished: { status: "PENDING" | "APPROVED" | "REJECTED"; insideMinutes: number | null } | null,
): { message: string; detail: string } {
  const message = `Overtime ended at ${formatClockTime(at, timezone)}`;
  if (!finished) return { message, detail: "Your overtime is recorded." };
  const recorded = `${formatDuration(finished.insideMinutes ?? 0)} of overtime recorded.`;
  const detail =
    finished.status === "APPROVED"
      ? `${recorded} Approved.`
      : finished.status === "PENDING"
        ? `${recorded} Waiting for approval.`
        : `${recorded} It was not approved.`;
  return { message, detail };
}

/* ------------------------------------------------------------------------
 * Minutes inside the area (§6.7)
 * --------------------------------------------------------------------- */

export interface PresencePoint {
  at: Date;
  lat: number;
  lng: number;
  accuracyM: number | null;
  isMocked?: boolean;
}

export interface PresenceArea {
  lat: number;
  lng: number;
  radiusM: number;
}

/** Accuracy worse than this can't say where the person was. */
export const PRESENCE_MAX_ACCURACY_M = 100;
/** At most this much of a point's accuracy is allowed beyond the radius. */
export const PRESENCE_ACCURACY_ALLOWANCE_M = 50;
/** How long one point stands for, at most. */
export const PRESENCE_GAP_MINUTES = 10;

/** Is the point inside any of the areas? Null when it can't be told. */
export function pointInside(p: PresencePoint, areas: PresenceArea[]): boolean | null {
  if (p.isMocked) return null;
  if (p.accuracyM != null && p.accuracyM > PRESENCE_MAX_ACCURACY_M) return null;
  if (areas.length === 0) return null;
  const allowance = Math.min(p.accuracyM ?? 0, PRESENCE_ACCURACY_ALLOWANCE_M);
  return areas.some((a) => distanceMetres(p, a) <= a.radiusM + allowance);
}

/**
 * Split `[from, to]` into minutes inside, outside and unknown. Each point
 * stands for the time until the next point, for at most `gapMinutes`;
 * anything not covered is unknown. The three always add up to the whole
 * span in minutes, with any rounding left in unknown.
 */
export function classifyPresence(input: {
  points: PresencePoint[];
  areas: PresenceArea[];
  from: Date;
  to: Date;
  gapMinutes?: number;
}): { insideMinutes: number; outsideMinutes: number; unknownMinutes: number } {
  const { areas, from, to, gapMinutes = PRESENCE_GAP_MINUTES } = input;
  const start = from.getTime();
  const end = to.getTime();
  const total = Math.max(0, Math.round((end - start) / 60_000));
  if (end <= start) return { insideMinutes: 0, outsideMinutes: 0, unknownMinutes: 0 };

  const sorted = [...input.points].sort((a, b) => a.at.getTime() - b.at.getTime());
  const gapMs = Math.max(0, gapMinutes) * 60_000;
  let insideMs = 0;
  let outsideMs = 0;
  for (let i = 0; i < sorted.length; i++) {
    const at = sorted[i].at.getTime();
    const next = i + 1 < sorted.length ? sorted[i + 1].at.getTime() : Infinity;
    const coverFrom = Math.max(at, start);
    const coverTo = Math.min(next, at + gapMs, end);
    if (coverTo <= coverFrom) continue;
    const inside = pointInside(sorted[i], areas);
    if (inside === true) insideMs += coverTo - coverFrom;
    else if (inside === false) outsideMs += coverTo - coverFrom;
  }

  const insideMinutes = Math.min(total, Math.round(insideMs / 60_000));
  const outsideMinutes = Math.min(total - insideMinutes, Math.round(outsideMs / 60_000));
  return { insideMinutes, outsideMinutes, unknownMinutes: total - insideMinutes - outsideMinutes };
}

/** Has the person left? True when the two most recent points are both outside. */
export function watchEnded(latest: PresencePoint[], areas: PresenceArea[]): boolean {
  if (latest.length < 2) return false;
  const [a, b] = [...latest].sort((x, y) => y.at.getTime() - x.at.getTime());
  return pointInside(a, areas) === false && pointInside(b, areas) === false;
}

/**
 * When the person left the work area after hours: the time of the second
 * of the first two consecutive points both outside, in time order. Null
 * while they haven't. A point whose place can't be told (bad accuracy,
 * mocked, no area to compare with) is never outside, so it never ends the
 * watch — and it breaks a pair. Two points at the same moment count once,
 * so a batch sent twice can't make one outside point a pair.
 */
export function watchLeftAt(points: readonly PresencePoint[], areas: PresenceArea[]): Date | null {
  const byTime = new Map<number, PresencePoint>();
  for (const p of points) byTime.set(p.at.getTime(), p);
  const sorted = [...byTime.values()].sort((a, b) => a.at.getTime() - b.at.getTime());
  let previousOutside = false;
  for (const p of sorted) {
    const outside = pointInside(p, areas) === false;
    if (outside && previousOutside) return p.at;
    previousOutside = outside;
  }
  return null;
}

/* ------------------------------------------------------------------------
 * Hours-based days and money
 * --------------------------------------------------------------------- */

/** FULL or SHORT for an hours-counted day; null when days follow the shift. */
export function dayStatus(input: {
  dayCountedBy: DayCountedBy;
  regularWorkedMinutes: number;
  shiftLength: number;
}): "FULL" | "SHORT" | null {
  if (input.dayCountedBy !== "HOURS") return null;
  return input.regularWorkedMinutes >= input.shiftLength ? "FULL" : "SHORT";
}

/** Overtime pay in whole rupees, rounded half up. */
export function overtimeAmount(minutes: number, ratePerHour: number): number {
  const m = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
  const r = Number.isFinite(ratePerHour) ? Math.max(0, ratePerHour) : 0;
  return Math.round((m * r) / 60);
}

/** Why an approver's minutes can't be used; null when they can. */
export function approvedMinutesRefusal(input: {
  minutes: number;
  fromAt: Date;
  toAt: Date;
  minimum: number;
}): string | null {
  const { minutes, fromAt, toAt, minimum } = input;
  if (!Number.isInteger(minutes) || minutes < 0) {
    return "Enter the overtime as a whole number of minutes.";
  }
  if (minutes < minimum) {
    return `Overtime under the minimum of ${formatDuration(minimum)} can't be approved.`;
  }
  const lasted = Math.floor((toAt.getTime() - fromAt.getTime()) / 60_000);
  if (minutes > lasted) {
    return `That's more than the ${formatDuration(lasted)} this overtime lasted.`;
  }
  return null;
}

/** The person's own rate where set, otherwise the company rate. */
export function effectiveRate(policy: WorkPolicy, personRate: number | null): number {
  return personRate != null && Number.isFinite(personRate) ? personRate : policy.overtimeRatePerHour;
}

/* ------------------------------------------------------------------------
 * Notification copy
 * --------------------------------------------------------------------- */

/** Notification titles stay within this many characters. */
export const NOTIFICATION_TITLE_MAX = 60;

/**
 * "‹Name› started overtime at 8:30 PM". A long name is shortened, never
 * the time, so the title stays within 60 characters.
 */
export function overtimeStartedTitle(name: string, time: string): string {
  const suffix = ` started overtime at ${time}`;
  const room = Math.max(1, NOTIFICATION_TITLE_MAX - suffix.length);
  const trimmed = name.trim();
  const shown = trimmed.length <= room ? trimmed : `${trimmed.slice(0, room - 1).trimEnd()}…`;
  return `${shown}${suffix}`;
}
