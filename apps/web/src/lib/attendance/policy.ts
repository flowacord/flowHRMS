/**
 * Attendance policy logic — pure functions, no I/O.
 *
 * Rules come from the approved documents:
 * - Grace is INCLUSIVE: exactly `graceMinutes` late is NOT late
 *   (edge-cases.md → "Late exactly at the grace boundary").
 * - GPS accuracy worse than 200 m cannot confirm the area; it becomes the
 *   outside-area approval path, never a silent pass or silent block.
 * - Consequences are computed, never generic
 *   (design-system-implementation-guide.md §5, decision D-011).
 *
 * Server time is authoritative for every recorded event; these helpers
 * receive the already-resolved server timestamp.
 */

import { dateKey, offDayOn, type OffDay, type WorkCalendar } from "./calendar";

export type LocationOutcome =
  | "INSIDE"
  | "OUTSIDE"
  | "UNCONFIRMED"
  | "NOT_REQUIRED";

/** Worst GPS accuracy that can still confirm a permitted area. */
export const MAX_ACCURACY_M = 200;

/** What a check-in tap should do, given how the day already stands. */
export type CheckInIntent =
  | "open-day" // nothing recorded yet — first punch of the day
  | "already-open" // checked in and still in; the tap is a repeat
  | "new-punch" // day was closed and multiple punches are allowed
  | "day-closed"; // day was closed and they are not

/**
 * One decision, in one place, for "can they check in right now?".
 *
 * It used to be implied by a UI branch that simply omitted the button and
 * a server action that silently returned "already recorded". Neither said
 * no, and neither said why — which edge-cases.md rules out: a blocked
 * second check-in is "blocked with an explanation, not a silent no-op".
 */
export function checkInIntent(input: {
  checkedIn: boolean;
  checkedOut: boolean;
  multiplePunchAllowed: boolean;
}): CheckInIntent {
  if (!input.checkedIn) return "open-day";
  if (!input.checkedOut) return "already-open";
  return input.multiplePunchAllowed ? "new-punch" : "day-closed";
}

/** An in/out pair. Open pairs (no check-out yet) count up to `now`. */
export interface WorkedPunch {
  checkInAt: Date;
  checkOutAt: Date | null;
  /** OVERTIME punches are counted by the overtime request, never here. */
  kind?: "REGULAR" | "OVERTIME";
}

/**
 * How long a visit may stay open before it stops being "at work".
 *
 * Long enough for any real shift including night work, so someone who
 * started at 22:00 can still check out at 06:00 the next morning — the case
 * that was broken. Short enough that a forgotten check-out is shown as a
 * check-out that wasn't recorded, counting no hours, rather than a 26-hour
 * day recorded as fact.
 */
export const MAX_OPEN_VISIT_HOURS = 18;

/** Has this visit been open so long that it is a forgotten check-out? */
export function isVisitStale(checkInAt: Date, now: Date): boolean {
  return now.getTime() - checkInAt.getTime() > MAX_OPEN_VISIT_HOURS * 3_600_000;
}

/** Is a day carrying a visit nobody closed? */
export function hasUnrecordedCheckOut(
  punches: readonly WorkedPunch[],
  now: Date,
): boolean {
  return punches.some((p) => !p.checkOutAt && isVisitStale(p.checkInAt, now));
}

/**
 * Minutes actually worked across a day's punches.
 *
 * Deliberately NOT last-out minus first-in: with more than one punch that
 * counts the gap between them — lunch, a delivery run, a trip home — as
 * time at work. Summing the pairs is the only version that stays true once
 * a day can be left and returned to.
 *
 * A visit left open past the deadline contributes NOTHING, rather than
 * climbing for ever. Someone who forgot to check out on Tuesday did not
 * work forty hours on Tuesday, and edge-cases.md forbids the alternative
 * of quietly inventing an end time: "No automatic check-out time is
 * invented." Zero, and the person's own day saying their check-out wasn't
 * recorded, is the honest answer. Nothing fills in the real time later:
 * the missed-punch correction flow was taken out in hardening batch 5
 * (ATTENDANCE.missed_punch_correction is `built: false`), so those hours
 * stay uncounted. The one exception is a company's own auto check-out rule
 * (autoCheckOutTime below): that closes the visit at the shift end, and
 * the hours count up to it.
 */
export function workedMinutes(punches: readonly WorkedPunch[], now: Date): number {
  let total = 0;
  for (const punch of punches) {
    // Overtime is its own figure (the overtime request), so a day's hours
    // never count the same minutes twice.
    if (punch.kind === "OVERTIME") continue;
    if (!punch.checkOutAt && isVisitStale(punch.checkInAt, now)) continue;
    const end = punch.checkOutAt ?? now;
    const ms = end.getTime() - punch.checkInAt.getTime();
    if (ms > 0) total += ms / 60_000;
  }
  return total;
}

/**
 * A finished day's worked minutes: the closed visits summed, overtime left
 * out. Null until the day is checked out. A day recorded before visits
 * existed (no punches) falls back to last-out minus first-in.
 */
export function closedDayMinutes(record: {
  checkInAt: Date | null;
  checkOutAt: Date | null;
  punches?: readonly WorkedPunch[] | null;
}): number | null {
  if (!record.checkInAt || !record.checkOutAt) return null;
  const closed = (record.punches ?? []).filter((p) => p.checkOutAt);
  if (closed.length === 0) {
    return Math.max(0, (record.checkOutAt.getTime() - record.checkInAt.getTime()) / 60_000);
  }
  return workedMinutes(closed, new Date(0)); // unused: every visit here is closed
}

export interface ShiftPolicy {
  startMinutes: number;
  endMinutes: number;
  graceMinutes: number;
}

export interface BranchPolicy {
  /** Optional so single-branch fixtures and older callers still type-check. */
  id?: string;
  name: string;
  lat: number | null;
  lng: number | null;
  /** Already resolved: the branch override, or the tenant default. */
  radiusM: number;
}

export interface Coordinates {
  lat: number;
  lng: number;
  accuracyM?: number | null;
}

/** Great-circle distance in metres (haversine). */
export function distanceMetres(a: Coordinates, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface LocationAssessment {
  outcome: LocationOutcome;
  distanceM: number | null;
  /** Employee-facing wording — "permitted area", never "geofence". */
  label: string;
}

/**
 * Assess where the person is relative to their permitted area.
 * `locationRequired` is the resolved feature flag (geofence/gps_capture).
 */
export function assessLocation(input: {
  locationRequired: boolean;
  branch: BranchPolicy | null;
  coords: Coordinates | null;
}): LocationAssessment {
  const { locationRequired, branch, coords } = input;

  if (!locationRequired || !branch || branch.lat == null || branch.lng == null) {
    return { outcome: "NOT_REQUIRED", distanceM: null, label: "" };
  }

  if (!coords) {
    return {
      outcome: "UNCONFIRMED",
      distanceM: null,
      label: "Location is off",
    };
  }

  if (coords.accuracyM != null && coords.accuracyM > MAX_ACCURACY_M) {
    return {
      outcome: "UNCONFIRMED",
      distanceM: null,
      label: "Location could not be confirmed",
    };
  }

  const distanceM = distanceMetres(coords, {
    lat: branch.lat,
    lng: branch.lng,
  });

  if (distanceM <= branch.radiusM) {
    return {
      outcome: "INSIDE",
      distanceM,
      label: `Inside ${branch.name} area`,
    };
  }

  return {
    outcome: "OUTSIDE",
    distanceM,
    label: `Outside permitted area — ${formatDistance(distanceM)} away`,
  };
}

/** "1.4 km" / "320 m" — the copy deck's distance shape. */
export function formatDistance(metres: number): string {
  if (metres >= 1000) return `${(metres / 1000).toFixed(1)} km`;
  return `${Math.round(metres)} m`;
}

/* ------------------------------------------------------------------------
 * Multiple locations.
 *
 * A company may operate from several places. `assessLocation` above is
 * deliberately untouched — it answers "am I inside THIS area?". The layer
 * below answers "which of my permitted areas applies?" and then delegates,
 * so the employee-facing wording can never drift between the two paths.
 * --------------------------------------------------------------------- */

/**
 * Resolve a location's radius: its own override, else the tenant default.
 * `??` not `||` — a deliberate 0 m override is a real value, not "unset".
 */
export function effectiveRadiusM(
  branchRadiusM: number | null | undefined,
  tenantDefaultM: number,
): number {
  return branchRadiusM ?? tenantDefaultM;
}

/**
 * Which locations count as a permitted area for this person.
 *
 * The home location always counts — even if it has been deactivated, so
 * someone is never locked out by a config change mid-shift. Every other
 * ACTIVE location counts only when the person is marked as roaming AND the
 * tenant has the feature on; the flag is the control, the per-person
 * setting alone is not (Constitution §5).
 */
export function candidateBranches(input: {
  homeBranch: BranchPolicy | null;
  activeBranches: readonly BranchPolicy[];
  canCheckInAtAnyBranch: boolean;
  anyBranchFeatureOn: boolean;
}): BranchPolicy[] {
  const { homeBranch, activeBranches, canCheckInAtAnyBranch, anyBranchFeatureOn } =
    input;

  if (!canCheckInAtAnyBranch || !anyBranchFeatureOn) {
    return homeBranch ? [homeBranch] : [];
  }

  const seen = new Set<string>();
  const result: BranchPolicy[] = [];
  for (const branch of [...(homeBranch ? [homeBranch] : []), ...activeBranches]) {
    const key = branch.id ?? branch.name;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(branch);
  }
  return result;
}

export interface NearestBranch {
  branch: BranchPolicy;
  distanceM: number;
  inside: boolean;
}

/**
 * The location this position should be judged against.
 *
 * Being INSIDE beats being nearer-but-outside: with different radii per
 * location, a further branch whose own radius contains you is the correct
 * match. Ties resolve by distance then id so the result is deterministic.
 */
export function nearestBranch(
  branches: readonly BranchPolicy[],
  coords: Coordinates,
): NearestBranch | null {
  const measured = branches
    .filter((b) => b.lat != null && b.lng != null)
    .map((branch) => {
      const distanceM = distanceMetres(coords, {
        lat: branch.lat as number,
        lng: branch.lng as number,
      });
      return { branch, distanceM, inside: distanceM <= branch.radiusM };
    });

  if (measured.length === 0) return null;

  measured.sort((a, b) => {
    if (a.inside !== b.inside) return a.inside ? -1 : 1;
    if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    return (a.branch.id ?? a.branch.name).localeCompare(
      b.branch.id ?? b.branch.name,
    );
  });

  return measured[0];
}

/**
 * The reason recorded when a company has locations but this person has
 * none: a setup gap the manager approves, never a silent pass, and never
 * judged against some other location.
 */
export const NO_WORK_LOCATION = "Your work location isn't set";

/**
 * The location named on the phone's attendance screen. Never another
 * location passed off as theirs (it used to show whichever came first).
 */
export function workLocationLabel(input: {
  homeName: string | null;
  /** They may check in at any location (the feature is on for the company). */
  roaming: boolean;
  companyHasLocations: boolean;
}): string {
  const home = (input.homeName ?? "").replace(/\(placeholder\)/gi, "").replace(/placeholder/gi, "").trim();
  if (home) return home;
  if (input.roaming && input.companyHasLocations) return "Any of your locations";
  if (input.companyHasLocations) return "Work location not set";
  return "Main Branch";
}

export interface AreaAssessment extends LocationAssessment {
  /** The location the outcome refers to. Null when no area applies. */
  branch: BranchPolicy | null;
}

/**
 * Assess a position against every permitted area. With one candidate the
 * result is identical to `assessLocation` — a parity test enforces that.
 */
export function assessArea(input: {
  locationRequired: boolean;
  branches: readonly BranchPolicy[];
  coords: Coordinates | null;
  /** The company has locations but none is this person's. */
  areaMissing?: boolean;
}): AreaAssessment {
  const { locationRequired, branches, coords } = input;

  const withCoords = branches.filter((b) => b.lat != null && b.lng != null);

  if (locationRequired && input.areaMissing && withCoords.length === 0) {
    return { outcome: "UNCONFIRMED", distanceM: null, label: NO_WORK_LOCATION, branch: null };
  }

  // No usable area, or the policy does not require one.
  if (!locationRequired || withCoords.length === 0) {
    return {
      ...assessLocation({ locationRequired, branch: null, coords }),
      branch: null,
    };
  }

  // Location off or too imprecise: the outcome does not depend on which
  // area we name, so delegate with the first candidate and keep the copy.
  if (!coords || (coords.accuracyM != null && coords.accuracyM > MAX_ACCURACY_M)) {
    return {
      ...assessLocation({ locationRequired, branch: withCoords[0], coords }),
      branch: null,
    };
  }

  const match = nearestBranch(withCoords, coords);
  if (!match) {
    return {
      ...assessLocation({ locationRequired, branch: null, coords }),
      branch: null,
    };
  }

  return {
    ...assessLocation({ locationRequired, branch: match.branch, coords }),
    branch: match.branch,
  };
}

/** A location as stored: its own radius may be unset. */
export interface StoredBranch {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  radiusM: number | null;
}

/**
 * The phone's check-in location judgement (/api/v1/attendance/punch), made
 * of the web's own pieces so the two can't disagree: the permitted areas
 * (candidateBranches), each with its effective radius, then assessArea.
 * Inside/outside is by distance, GPS worse than MAX_ACCURACY_M can't be
 * confirmed, and roaming staff match a location whose radius contains
 * them before a nearer one that doesn't.
 *
 * With the company's location check switched off (`locationRequired`
 * false, the `geofence` feature), or no location to judge against, the
 * outcome is NOT_REQUIRED and nothing goes for approval, exactly as on the
 * web.
 */
export function judgeCheckInLocation(input: {
  /** The company's location check (the `geofence` feature), as the web resolves it. */
  locationRequired: boolean;
  home: StoredBranch | null;
  /** The company's other active locations; used only for roaming staff. */
  others: readonly StoredBranch[];
  /** May check in at any location (person setting AND company feature). */
  roams: boolean;
  companyRadiusM: number;
  coords: Coordinates | null;
  /** The company has locations but none is this person's. */
  areaMissing: boolean;
}): {
  outcome: LocationOutcome;
  distanceM: number | null;
  /** The location judged against, else their home one (as the web records). */
  branchId: string | null;
  radiusM: number | null;
  label: string;
} {
  const toPolicy = (b: StoredBranch): BranchPolicy => ({
    id: b.id,
    name: b.name,
    lat: b.lat,
    lng: b.lng,
    radiusM: effectiveRadiusM(b.radiusM, input.companyRadiusM),
  });
  const homeBranch = input.home ? toPolicy(input.home) : null;
  const area = assessArea({
    locationRequired: input.locationRequired,
    branches: candidateBranches({
      homeBranch,
      activeBranches: input.roams ? input.others.map(toPolicy) : [],
      canCheckInAtAnyBranch: input.roams,
      anyBranchFeatureOn: input.roams,
    }),
    coords: input.coords,
    areaMissing: input.areaMissing,
  });
  const judged = area.branch ?? homeBranch;
  return {
    outcome: area.outcome,
    distanceM: area.distanceM,
    branchId: judged?.id ?? null,
    radiusM: judged?.radiusM ?? null,
    label: area.label,
  };
}

/**
 * Minutes late against the shift start, applying the inclusive grace rule.
 * `nowMinutes` is minutes-from-midnight in the tenant's timezone.
 */
export function lateMinutes(
  nowMinutes: number,
  shift: ShiftPolicy,
): number {
  const past = nowMinutes - shift.startMinutes;
  if (past <= shift.graceMinutes) return 0; // grace is inclusive
  return past;
}

/**
 * The consequence contract (implementation guide §5): a computed sentence
 * rendered before the control AND appended to its accessible name.
 * A generic fallback is not acceptable.
 */
export interface Consequence {
  sentence: string;
  detail?: string;
  requiresReason: boolean;
}

export function checkInConsequence(input: {
  location: LocationAssessment;
  lateBy: number;
  branchName?: string;
}): Consequence | null {
  const { location, lateBy, branchName } = input;

  if (location.outcome === "OUTSIDE" && location.distanceM != null) {
    return {
      sentence: `You are ${formatDistance(location.distanceM)} outside the ${branchName ?? "branch"} area.`,
      detail:
        "You can still check in. It will be sent to your manager for approval with your reason.",
      requiresReason: true,
    };
  }

  if (location.outcome === "UNCONFIRMED") {
    return {
      sentence: location.label === NO_WORK_LOCATION ? `${NO_WORK_LOCATION}.` : "Your location could not be confirmed.",
      detail:
        "You can still check in. It will be sent to your manager for approval with your reason.",
      requiresReason: true,
    };
  }

  if (lateBy > 0) {
    return {
      sentence: `Checking in now will record a late arrival of ${lateBy} minutes.`,
      detail: "Your manager will see this in today's attendance review.",
      requiresReason: false,
    };
  }

  return null;
}

/** Button label follows the consequence (copy-deck.md §2). */
export function checkInButtonLabel(consequence: Consequence | null): string {
  return consequence?.requiresReason ? "Check In — needs approval" : "Check In";
}

/* ------------------------------------------------------------------------
 * The check-in state contract.
 *
 * This lives in the PURE module on purpose: the server action and the
 * browser card both call `computeCheckInState`, so the sentence shown
 * before the tap is by construction the sentence that gets recorded
 * (design decision D-011). Putting it in a `server-only` module would
 * force the card to re-implement it, which is exactly the drift this
 * contract forbids.
 * --------------------------------------------------------------------- */

export interface TodayAttendance {
  recordId: string | null;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  lateMinutes: number;
  reviewStatus:
    | "NONE"
    | "PENDING"
    | "APPROVED"
    | "REJECTED"
    | "DETAILS_REQUESTED";
  exemptionStatus: "NONE" | "REQUESTED" | "EXEMPTED" | "DECLINED";
  checkInOutcome: LocationOutcome | null;
  checkInDistanceM: number | null;
  offlineCaptured: boolean;
  /** Every in/out pair today, in order. Hours are summed from these. */
  punches?: WorkedPunch[];
  /** Today's overtime and working-hours state (spec 2026-12-05-overtime §6.12). */
  overtime?: TodayOvertime;
}

/**
 * Today's overtime, as the check-in card and the phone show it. Times are
 * ISO strings. Built by `todayOvertime` (lib/overtime/policy.ts).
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
    status: "PENDING" | "APPROVED" | "REJECTED";
    fromAt: string;
    toAt: string | null;
    insideMinutes: number | null;
    approvedMinutes: number | null;
  } | null;
  dayCountedBy: DayCountedBy;
  /** When this person's day ends (§6.2); null before check-in. */
  personalEndAt: string | null;
  /** HOURS mode only: regular hours reached the shift length or not. */
  dayStatus: "FULL" | "SHORT" | null;
}

export interface AttendanceContext {
  timezone: string;
  /** The person's home location, if one is set. */
  homeBranch: BranchPolicy | null;
  /** Every permitted area for this person, radii already resolved. */
  branches: BranchPolicy[];
  canCheckInAtAnyBranch: boolean;
  /** The tenant has locations but this person has none assigned. */
  branchMissing: boolean;
  shift: ShiftPolicy & { name: string };
  locationRequired: boolean;
  /** ATTENDANCE.multiple_punch — may they come back after checking out? */
  multiplePunchAllowed: boolean;
  today: TodayAttendance | null;
  /**
   * The company calendar and this person's weekly offs. A check-in on a day
   * off is recorded but is never late. Optional: absent means "no days off",
   * which is how contexts built before the work calendar behaved.
   */
  workCalendar?: { calendar: WorkCalendar; weeklyOffDays: number[] };
  /** Today's day off, if it is one — resolved on the server for display. */
  offToday?: OffDay | null;
}

/** The day off `now` falls on for this person, if any. */
export function offDayAt(context: AttendanceContext, now: Date): OffDay | null {
  if (!context.workCalendar) return null;
  return offDayOn(
    dateKey(workDateInTimezone(now, context.timezone)),
    context.workCalendar.calendar,
    context.workCalendar.weeklyOffDays,
  );
}

export interface CheckInState {
  location: AreaAssessment;
  lateBy: number;
  consequence: Consequence | null;
}

/**
 * Everything the check-in control needs, from a context and a position.
 * The consequence names the MATCHED area, not the home one — an approver
 * reading "410 m outside the Bhiwandi Warehouse area" can act on it;
 * "31 km outside the Andheri Shop area" would mislead them.
 */
export function computeCheckInState(
  context: AttendanceContext,
  coords: Coordinates | null,
  now: Date,
): CheckInState {
  const location = assessArea({
    locationRequired: context.locationRequired,
    branches: context.branches,
    coords,
    areaMissing: context.branchMissing,
  });

  // Coming in on a weekly off or a holiday is never "late" — there was no
  // shift to be late for.
  const lateBy = offDayAt(context, now)
    ? 0
    : lateMinutes(minutesInTimezone(now, context.timezone), context.shift);

  return {
    location,
    lateBy,
    consequence: checkInConsequence({
      location,
      lateBy,
      branchName: location.branch?.name ?? context.homeBranch?.name,
    }),
  };
}

/* ------------------------------------------------------------------------
 * Evidence: what a past record says about itself.
 * --------------------------------------------------------------------- */

export interface SnapshotBranch {
  id?: string;
  name: string;
  lat: number | null;
  lng: number | null;
  radiusM: number;
}

/**
 * What was true when an attendance record was written. Stored on the
 * record so a later rename, move or policy change cannot alter what a
 * past day says (edge-cases.md → "Policy changed mid-month").
 *
 * `v` absent means the Phase 3 shape; old rows are never rewritten.
 */
export interface AttendanceSnapshot {
  v?: number;
  policyVersion?: number;
  locationRequired?: boolean;
  canCheckInAtAnyBranch?: boolean;
  shift?: (ShiftPolicy & { name?: string }) | null;
  homeBranch?: SnapshotBranch | null;
  matchedBranch?: SnapshotBranch | null;
  radiusSource?: "branch" | "tenant-default";
  candidateBranchCount?: number;
  outcome?: LocationOutcome;
  distanceM?: number | null;
  /** The exact sentence the employee read and accepted. */
  consequenceSentence?: string | null;
  /** Phase 3 shape kept for old rows. */
  radiusM?: number | null;
  /**
   * Set when the company's auto check-out rule closed the day, not the
   * person (lib/attendance/auto-checkout.ts). `at` is the check-out it wrote.
   */
  autoCheckOut?: {
    at: string;
    afterMinutes: number;
    policyVersion: number;
    /** The company's last check-out time ended it, not the shift end. Unset on older rows. */
    byCutoff?: boolean;
  };
  /**
   * When the "still at work? start overtime" reminder was sent for this
   * day (lib/route/service.ts), so it goes once. Unset on older rows.
   */
  overtimeReminderAt?: string;
}

/**
 * Was this record's check-out written by the auto check-out rule? Only
 * while the check-out it wrote is still the record's: a later visit and a
 * real check-out (multiple punch) make the day the person's own again.
 */
/**
 * Did the company's last check-out time (rather than the shift end) end
 * this auto check-out? Only rows written since the mark was kept say so.
 */
export function autoClosedByCutoff(record: { checkOutAt: Date | null; policySnapshot?: unknown }): boolean {
  if (!isAutoCheckedOut(record)) return false;
  return (record.policySnapshot as AttendanceSnapshot | null | undefined)?.autoCheckOut?.byCutoff === true;
}

export function isAutoCheckedOut(record: {
  checkOutAt: Date | null;
  policySnapshot?: unknown;
}): boolean {
  const auto = (record.policySnapshot as AttendanceSnapshot | null | undefined)
    ?.autoCheckOut;
  return (
    auto != null &&
    record.checkOutAt != null &&
    auto.at === record.checkOutAt.toISOString()
  );
}

export interface RecordDescription {
  /** The location name as recorded, or the current one for older rows. */
  branchName: string | null;
  /** True when the name comes from a live join, not the record itself. */
  branchNameIsCurrent: boolean;
  radiusM: number | null;
  radiusSource: "branch" | "tenant-default" | null;
  consequenceSentence: string | null;
  policyVersion: number | null;
}

/**
 * Explain a stored attendance record, preferring what the record itself
 * captured over anything that may have changed since.
 */
export function describeAttendanceRecord(input: {
  snapshot: AttendanceSnapshot | null | undefined;
  /** Current name from the branch join, used only as a fallback. */
  currentBranchName?: string | null;
}): RecordDescription {
  const snapshot = input.snapshot ?? {};
  const recorded = snapshot.matchedBranch ?? snapshot.homeBranch ?? null;

  if (recorded?.name) {
    return {
      branchName: recorded.name,
      branchNameIsCurrent: false,
      radiusM: recorded.radiusM ?? snapshot.radiusM ?? null,
      radiusSource: snapshot.radiusSource ?? null,
      consequenceSentence: snapshot.consequenceSentence ?? null,
      policyVersion: snapshot.policyVersion ?? null,
    };
  }

  // Phase 3 rows carry no branch by value — fall back to the live join and
  // say so, rather than implying the name was the one recorded.
  return {
    branchName: input.currentBranchName ?? null,
    branchNameIsCurrent: input.currentBranchName != null,
    radiusM: snapshot.radiusM ?? null,
    radiusSource: null,
    consequenceSentence: snapshot.consequenceSentence ?? null,
    policyVersion: snapshot.policyVersion ?? null,
  };
}

/** Duration in data contexts is `h:mm` (implementation guide §8). */
export function formatDuration(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}`;
}

/** Minutes from midnight for a date, in the given IANA timezone. */
export function minutesInTimezone(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hour * 60 + minute;
}

/** The tenant-local calendar date (YYYY-MM-DD) for a moment in time. */
export function workDateInTimezone(date: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(date);
  return new Date(`${parts}T00:00:00.000Z`);
}

/** "9:42 AM" in the tenant's timezone — confirmation copy. */
export function formatClockTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone,
  }).format(date);
}

/** "Fri, 7 Aug 2026" — never MM/DD (implementation guide §8). */
export function formatLongDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(date);
}

/** "09:30" from minutes-from-midnight. */
export function formatShiftTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** How far a moment in `timeZone` is ahead of UTC, in milliseconds. */
function timezoneOffsetMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(at));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const wallClockAsUtc = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  return wallClockAsUtc - Math.floor(at / 1000) * 1000;
}

/** The moment `minutes` past midnight on local date `key` (YYYY-MM-DD) in `timeZone`. */
export function momentInTimezone(key: string, minutes: number, timeZone: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  const wallClock = Date.UTC(year, month - 1, day) + minutes * 60_000;
  // Twice, so a moment either side of a clock change lands on the right offset.
  const first = wallClock - timezoneOffsetMs(wallClock, timeZone);
  return new Date(wallClock - timezoneOffsetMs(first, timeZone));
}

/* ------------------------------------------------------------------------
 * Auto check-out.
 *
 * Off unless a company switches it on (Attendance settings). FlowHRMS
 * otherwise never writes a check-out nobody gave it (DECISIONS.md D-P6-04);
 * with it on, the COMPANY has given one — the end of the shift — and the
 * record says the check-out was automatic rather than passing it off as a
 * tap (isAutoCheckedOut).
 * --------------------------------------------------------------------- */

/** The auto check-out part of the attendance policy. */
export interface AutoCheckOutPolicy {
  autoCheckOut?: boolean;
  /** Minutes after the shift ends; 0 checks out exactly at the shift end. */
  autoCheckOutAfterMinutes?: number;
  /** When it was switched on. Visits that began earlier are left as they are. */
  autoCheckOutSince?: string | null;
}

/** The longest an admin can leave after the shift end — room for overtime. */
export const MAX_AUTO_CHECK_OUT_DELAY_MINUTES = 240;

/**
 * The auto check-out settings to store, given the ones in force. The start
 * date is kept while the rule stays on and set afresh when it is switched
 * on, so switching it on never reaches back over days already recorded.
 */
export function nextAutoCheckOutPolicy(
  previous: AutoCheckOutPolicy | null | undefined,
  next: { autoCheckOut: boolean; autoCheckOutAfterMinutes: number },
  now: Date,
): Required<AutoCheckOutPolicy> {
  const since = next.autoCheckOut
    ? previous?.autoCheckOut && previous.autoCheckOutSince
      ? previous.autoCheckOutSince
      : now.toISOString()
    : null;
  return {
    autoCheckOut: next.autoCheckOut,
    autoCheckOutAfterMinutes: next.autoCheckOutAfterMinutes,
    autoCheckOutSince: since,
  };
}

/** How a working day is counted: by the shift's clock, or by its length. */
export type DayCountedBy = "SHIFT" | "HOURS";

/** A shift's length in minutes, wrapping past midnight; equal ends are a full day. */
export function shiftLengthMinutes(shift: { startMinutes: number; endMinutes: number }): number {
  const length = (((shift.endMinutes - shift.startMinutes) % 1440) + 1440) % 1440;
  return length === 0 ? 1440 : length;
}

/** The first end of the shift after the check-in (a night shift ends tomorrow). */
function shiftEndAfter(checkInAt: Date, shiftEndMinutes: number, timezone: string): Date {
  const checkInDay = workDateInTimezone(checkInAt, timezone);
  const shiftEnd = momentInTimezone(dateKey(checkInDay), shiftEndMinutes, timezone);
  if (shiftEnd > checkInAt) return shiftEnd;
  // A night shift, or a check-in after today's end: the next one.
  const nextDay = new Date(checkInDay.getTime() + 24 * 3_600_000);
  return momentInTimezone(dateKey(nextDay), shiftEndMinutes, timezone);
}

/**
 * When this person's working day ends (spec §6.2).
 *
 * SHIFT: the shift end. HOURS: the later of the shift end and the check-in
 * plus the shift's length, so someone who came in late still works a full
 * day and someone who came in early still stays to the shift end.
 */
export function personalEnd(input: {
  checkInAt: Date;
  shift: { startMinutes: number; endMinutes: number };
  timezone: string;
  dayCountedBy: DayCountedBy;
}): Date {
  const { checkInAt, shift, timezone, dayCountedBy } = input;
  const shiftEnd = shiftEndAfter(checkInAt, shift.endMinutes, timezone);
  if (dayCountedBy !== "HOURS") return shiftEnd;
  const byLength = new Date(checkInAt.getTime() + shiftLengthMinutes(shift) * 60_000);
  return byLength > shiftEnd ? byLength : shiftEnd;
}

/**
 * The company's last check-out time: the first moment at
 * `lastCheckOutMinutes` strictly after `after`, on `after`'s local date or
 * the next one.
 *
 * Callers pass the day's FIRST check-in as both `after` and `checkInAt`
 * ("the visit's cut-off"), so nobody stays checked in past the last
 * check-out time of their working day. Null when there is no last
 * check-out time, or when it would fall more than MAX_OPEN_VISIT_HOURS
 * after the check-in (that day has no cut-off).
 */
export function cutoffAfter(input: {
  after: Date;
  checkInAt: Date;
  lastCheckOutMinutes: number | null;
  timezone: string;
}): Date | null {
  const { after, checkInAt, lastCheckOutMinutes, timezone } = input;
  if (lastCheckOutMinutes == null) return null;
  const day = workDateInTimezone(after, timezone);
  let cutoff = momentInTimezone(dateKey(day), lastCheckOutMinutes, timezone);
  if (cutoff <= after) {
    const nextDay = new Date(day.getTime() + 24 * 3_600_000);
    cutoff = momentInTimezone(dateKey(nextDay), lastCheckOutMinutes, timezone);
  }
  if (cutoff.getTime() - checkInAt.getTime() > MAX_OPEN_VISIT_HOURS * 3_600_000) {
    return null;
  }
  return cutoff;
}

/**
 * When the auto check-out rule closes a visit left open: the end of the
 * person's day after they checked in (the shift end, or their personal end
 * when days are counted by hours and the shift start is known), plus the
 * company's delay, but never later than the last check-out time.
 *
 * Null when the rule does not cover the visit — it is off, the visit began
 * before it was switched on, or the closing time would be further than
 * MAX_OPEN_VISIT_HOURS from the check-in (someone who checked in after
 * their shift had already ended has no shift end to be closed at).
 */
export function autoCheckOutTime(input: {
  checkInAt: Date;
  shiftEndMinutes: number;
  /** Needed for an hours-counted day; without it the shift end is used. */
  shiftStartMinutes?: number;
  /**
   * The day's FIRST check-in. The cut-off and the hours-counted personal end
   * belong to the working day, so a later visit uses this, not its own check-in.
   */
  dayFirstCheckInAt?: Date;
  timezone: string;
  policy:
    | (AutoCheckOutPolicy & {
        dayCountedBy?: DayCountedBy;
        lastCheckOutMinutes?: number | null;
      })
    | null
    | undefined;
}): Date | null {
  const { checkInAt, shiftEndMinutes, shiftStartMinutes, timezone, policy } = input;
  const dayStart = input.dayFirstCheckInAt ?? checkInAt;
  if (!policy?.autoCheckOut) return null;

  if (policy.autoCheckOutSince) {
    const since = new Date(policy.autoCheckOutSince);
    if (!Number.isNaN(since.getTime()) && checkInAt < since) return null;
  }

  const dayEnd =
    policy.dayCountedBy === "HOURS" && shiftStartMinutes != null
      ? personalEnd({
          checkInAt: dayStart,
          shift: { startMinutes: shiftStartMinutes, endMinutes: shiftEndMinutes },
          timezone,
          dayCountedBy: "HOURS",
        })
      : shiftEndAfter(checkInAt, shiftEndMinutes, timezone);

  const delay = Math.min(
    MAX_AUTO_CHECK_OUT_DELAY_MINUTES,
    Math.max(0, Math.round(policy.autoCheckOutAfterMinutes ?? 0)),
  );
  let at = new Date(dayEnd.getTime() + delay * 60_000);

  const lastCheckOut =
    typeof policy.lastCheckOutMinutes === "number" ? policy.lastCheckOutMinutes : null;
  const cutoff = cutoffAfter({ after: dayStart, checkInAt: dayStart, lastCheckOutMinutes: lastCheckOut, timezone });
  if (cutoff && cutoff < at) at = cutoff;

  // A visit opened after the day's cut-off has no closing time of its own.
  if (at.getTime() <= checkInAt.getTime()) return null;
  if (at.getTime() - checkInAt.getTime() > MAX_OPEN_VISIT_HOURS * 3_600_000) {
    return null;
  }
  return at;
}

/** A queued action older than this is refused rather than back-dated. */
export const MAX_QUEUE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Tolerance for an ordinary clock drift before it counts as the future. */
export const CLOCK_SKEW_TOLERANCE_MS = 2 * 60 * 1000;

/**
 * Resolve a device-supplied capture time. Shared by attendance and field
 * visits, so a queued tap is judged by exactly the same rule.
 *
 * The device clock can be wrong or manipulated (edge-cases.md → "Phone
 * clock wrong"), so a time in the future or improbably old is refused
 * outright rather than quietly trusted or quietly ignored.
 */
export function resolveCapturedAt(
  raw: string | undefined,
  now: Date,
): { at: Date | null; skewMs: number; rejected?: string } {
  if (!raw) return { at: null, skewMs: 0 };

  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) {
    return { at: null, skewMs: 0, rejected: "That saved time could not be read." };
  }

  const skewMs = now.getTime() - at.getTime();
  if (skewMs < -CLOCK_SKEW_TOLERANCE_MS) {
    return {
      at: null,
      skewMs,
      rejected:
        "This phone's clock is ahead of ours. Check the date and time on the phone, then try again.",
    };
  }
  if (skewMs > MAX_QUEUE_AGE_MS) {
    return {
      at: null,
      skewMs,
      rejected:
        "This was saved more than a week ago and can't be sent now. Ask your manager to record it.",
    };
  }

  return { at, skewMs };
}
