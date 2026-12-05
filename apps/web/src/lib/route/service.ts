import "server-only";

import { after } from "next/server";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import type { AppSession } from "@/lib/auth/types";
import { consentStandings } from "@/lib/consent/record";
import { isAutoCheckedOut, isVisitStale } from "@/lib/attendance/policy";
import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";
import { loadAttendancePolicyMeta } from "@/lib/attendance/service";
import { effectiveRadiusM } from "@/lib/attendance/policy";
import { notify } from "@/lib/notifications";
import {
  classifyPresence,
  overtimeIsOn,
  overtimeWindow,
  pointInside,
  watchEnded,
  watchLeftAt,
  type PresenceArea,
  type PresencePoint,
} from "@/lib/overtime/policy";
import { loadWorkPolicy, presenceAreasFor } from "@/lib/overtime/service";
import { routeTrackingOn, trackedRole } from "./switch";
import type { FieldVisitsPolicy } from "@/lib/field-visits/policy";
import { loadTeam, type TeamMember, type TeamScope } from "@/lib/field-visits/team";
import { dateKeyIn } from "@/lib/field-visits/state";
import {
  analyseDay,
  fromStoredSummary,
  liveStatus,
  toStoredSummary,
  type DayRoute,
  type KnownSpot,
  type LiveStatus,
  type RouteActivity,
  type RouteSignalKind,
} from "./analyse";

/**
 * Route tracking (ROUTE-TRACKING.md): who records, storing what the phone
 * sends, and reading a day back. Tenant and person always come from the
 * session — never from what the phone says.
 */

/** Raw points older than this are deleted; the day's summary stays. */
export const ROUTE_RETENTION_DAYS = 60;
/** A phone clock this far ahead of ours is not believed. */
const CLOCK_AHEAD_MS = 2 * 60_000;
/** Saved places count as "there" within this distance of their spot. */
const PLACE_RADIUS_M = 150;

export type StopReason = "company_off" | "not_enrolled" | "no_consent" | "checked_out";

export interface RouteStanding {
  /** The company records routes at all (field visit rules). */
  companyOn: boolean;
  /** The company has switched it on for this person. */
  enrolled: boolean;
  /** The person agreed (employee notice, `work_route`). */
  consented: boolean;
  day: { recordId: string; checkInAt: Date } | null;
  /**
   * After an automatic check-out, with overtime on, the phone keeps
   * recording until the day's cut-off while the person stays inside the
   * work area, so overtime can count from the check-out (overtime spec
   * §6.8). Null when not watching.
   */
  watch: { recordId: string; until: Date } | null;
  /** Record now? Null reason means yes. */
  stopReason: StopReason | null;
}

/** Whether this person agreed to route tracking on the current notice. */
export async function workRouteConsented(session: AppSession): Promise<boolean> {
  if (session.source !== "supabase") return false;
  const [standing] = await consentStandings(session.user.id, ["employee"]);
  return (
    standing?.status.state === "current" &&
    standing.status.choices.some((c) => c.key === "work_route" && c.granted)
  );
}

/** The person's open working day at `at`, if one is open. */
async function openPunch(tenantId: string, membershipId: string, at: Date) {
  const punch = await getDb().attendancePunch.findFirst({
    where: { checkOutAt: null, record: { tenantId, membershipId } },
    orderBy: { checkInAt: "desc" },
    select: { recordId: true, checkInAt: true },
  });
  if (!punch || punch.checkInAt > at || isVisitStale(punch.checkInAt, at)) return null;
  return punch;
}

/**
 * The after-hours window of the person's latest day (overtime spec §6.8):
 * from the automatic check-out to the day's cut-off, while overtime is on.
 * Points in it belong to that day even though no punch covers them, so
 * overtime can count the time inside from the automatic check-out.
 *
 * Once overtime has started the window still runs from the automatic
 * check-out (the request's `fromAt`), but only points before the overtime
 * punch need it (`acceptUntil`) — the punch covers the rest — so points
 * queued offline before the start still land.
 */
interface AfterHours {
  recordId: string;
  /** The automatic check-out. */
  from: Date;
  /** The day's cut-off. */
  until: Date;
  /** Points before this are accepted onto the day. */
  acceptUntil: Date;
  overtimeStarted: boolean;
  reminderMinutes: number;
}

async function afterHoursWindow(
  tenantId: string,
  membershipId: string,
  timezone: string,
  /** The Permitted-area check: overtime — and its watch — is off without it. */
  geofenceOn: boolean,
): Promise<AfterHours | null> {
  const record = await getDb().attendanceRecord.findFirst({
    where: { tenantId, membershipId, checkInAt: { not: null } },
    orderBy: { workDate: "desc" },
    select: {
      id: true,
      checkInAt: true,
      checkOutAt: true,
      policySnapshot: true,
      punches: { orderBy: { sequence: "asc" }, select: { checkInAt: true, checkOutAt: true } },
      overtimeRequest: { select: { fromAt: true, punchInAt: true } },
    },
  });
  if (!record?.checkInAt) return null;
  const policy = await loadWorkPolicy(tenantId);
  if (!overtimeIsOn(policy, geofenceOn)) return null;
  // The cut-off belongs to the working day: it follows the day's first
  // check-in, as the settle that closes overtime works it out.
  const checkInAt = record.punches[0]?.checkInAt ?? record.checkInAt;
  const base = { recordId: record.id, reminderMinutes: policy.overtimeReminderMinutes };

  if (record.overtimeRequest) {
    const window = overtimeWindow({ autoCheckOutAt: record.overtimeRequest.fromAt, checkInAt, policy, timezone });
    if (!window) return null;
    const punchIn = record.overtimeRequest.punchInAt;
    return {
      ...base,
      ...window,
      acceptUntil: punchIn < window.until ? punchIn : window.until,
      overtimeStarted: true,
    };
  }

  if (!isAutoCheckedOut(record)) return null;
  const last = record.punches.at(-1);
  if (last && !last.checkOutAt) return null;
  const autoCheckOutAt = last?.checkOutAt ?? record.checkOutAt;
  if (!autoCheckOutAt) return null;
  const window = overtimeWindow({ autoCheckOutAt, checkInAt, policy, timezone });
  if (!window) return null;
  return { ...base, ...window, acceptUntil: window.until, overtimeStarted: false };
}

/** The latest two points since the automatic check-out, newest first. */
function latestAfterHours(tenantId: string, window: AfterHours): Promise<PresencePoint[]> {
  return getDb().routePoint.findMany({
    where: { tenantId, recordId: window.recordId, at: { gte: window.from } },
    orderBy: { at: "desc" },
    take: 2,
    select: { at: true, lat: true, lng: true, accuracyM: true, isMocked: true },
  });
}

interface StandingDetail {
  standing: RouteStanding;
  /**
   * The latest day's after-hours window, watched or not; undefined when it
   * wasn't looked up (a day is open, or the person isn't recorded).
   */
  afterHours: AfterHours | null | undefined;
  /** The person's work areas, read when the watch was checked. */
  areas: PresenceArea[];
}

/** Should this person's phone be recording right now, and if not, why not. */
export async function routeStanding(session: AppSession, now = new Date()): Promise<RouteStanding> {
  return (await standingDetail(session, now)).standing;
}

async function standingDetail(session: AppSession, now: Date): Promise<StandingDetail> {
  const tenantId = session.tenant.id;
  const membershipId = session.membership.id;
  // A day the company closes automatically at the end of the shift closes
  // here too. Auto check-out has no scheduler — it settles when attendance
  // is read — so without this a phone left recording in a pocket was told
  // to "continue", and its points accepted, until someone opened the
  // attendance screen (or for up to 18 hours). The check-out time written
  // is the shift end, so points after it land on no day and are dropped.
  try {
    await settleAutoCheckOuts({ tenantId, timezone: session.tenant.timezone, membershipId, now });
  } catch (err) {
    console.error("[route] auto check-out could not be settled", err);
  }
  const [companyOn, consented, day] = await Promise.all([
    routeTrackingOn(session),
    workRouteConsented(session),
    openPunch(tenantId, membershipId, now),
  ]);
  // Everyone but owners, whenever the company has it on (switch.ts).
  const enrolled = companyOn && trackedRole(session.membership.roleKey);

  // Only those already recorded are watched after hours.
  let afterHours: AfterHours | null | undefined;
  let areas: PresenceArea[] = [];
  let watch: RouteStanding["watch"] = null;
  if (enrolled && consented && !day) {
    // Recording on means the Permitted-area check is on (routeTrackingOn).
    afterHours = await afterHoursWindow(tenantId, membershipId, session.tenant.timezone, companyOn);
    if (
      afterHours &&
      !afterHours.overtimeStarted &&
      now.getTime() >= afterHours.from.getTime() &&
      now.getTime() < afterHours.until.getTime()
    ) {
      const [latest, found] = await Promise.all([
        latestAfterHours(tenantId, afterHours),
        presenceAreasFor(tenantId, membershipId),
      ]);
      areas = found;
      if (!watchEnded(latest, areas)) watch = { recordId: afterHours.recordId, until: afterHours.until };
    }
  }

  const stopReason: StopReason | null = !companyOn
    ? "company_off"
    : !enrolled
      ? "not_enrolled"
      : !consented
        ? "no_consent"
        : !day && !watch
          ? "checked_out"
          : null;
  return { standing: { companyOn, enrolled, consented, day, watch, stopReason }, afterHours, areas };
}

export interface PointInput {
  at: Date;
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  isMocked: boolean;
  batteryPct: number | null;
  activity: RouteActivity | null;
}

/** Steps the phone counted in one 2-second bucket. */
export interface StepInput {
  at: Date;
  steps: number;
  headingDeg: number | null;
}

export interface SignalInput {
  at: Date;
  kind: RouteSignalKind;
  detail: string | null;
}

export interface IngestResult {
  accepted: number;
  dropped: number;
  tracking: "continue" | "stop";
  reason: StopReason | null;
}

/**
 * Store what the phone sent. Each point goes to the punch whose check-in to
 * check-out contains it — so points queued offline and sent after check-out
 * still land on their own day — or, after an automatic check-out with
 * overtime on, to the day whose after-hours window contains it; anything
 * else is dropped. A batch sent twice is stored once.
 */
export async function ingestRoute(
  session: AppSession,
  input: { points: PointInput[]; signals: SignalInput[]; steps?: StepInput[] },
  now = new Date(),
): Promise<IngestResult> {
  const tenantId = session.tenant.id;
  const membershipId = session.membership.id;
  const db = getDb();
  const detail = await standingDetail(session, now);
  const { standing, areas } = detail;
  const recording = standing.companyOn && standing.enrolled;

  const believable = <T extends { at: Date }>(x: T) => x.at.getTime() <= now.getTime() + CLOCK_AHEAD_MS;
  const points = input.points.filter(believable);
  const signals = input.signals.filter(believable);
  const steps = (input.steps ?? []).filter(believable);
  const times = [...points, ...signals, ...steps].map((x) => x.at.getTime());

  // The punches these times could belong to.
  const punches =
    times.length === 0
      ? []
      : await db.attendancePunch.findMany({
          where: {
            record: { tenantId, membershipId },
            checkInAt: { lte: new Date(Math.max(...times)) },
            OR: [{ checkOutAt: null }, { checkOutAt: { gte: new Date(Math.min(...times)) } }],
          },
          select: { recordId: true, checkInAt: true, checkOutAt: true },
        });
  const punchFor = (at: Date): string | null => {
    for (const p of punches) {
      const end = p.checkOutAt ?? (isVisitStale(p.checkInAt, now) ? null : now);
      if (end && at.getTime() >= p.checkInAt.getTime() && at.getTime() <= end.getTime() + CLOCK_AHEAD_MS) {
        return p.recordId;
      }
    }
    return null;
  };
  // The after-hours window, worked out from the day itself rather than from
  // whether the watch is still on, so queued points still land. Looked up
  // here only when a day is open (e.g. overtime running) and something
  // falls outside every punch.
  let afterHours = detail.afterHours;
  if (
    afterHours === undefined &&
    recording &&
    standing.consented &&
    times.some((t) => punchFor(new Date(t)) === null)
  ) {
    afterHours = await afterHoursWindow(tenantId, membershipId, session.tenant.timezone, standing.companyOn);
  }
  const dayFor = (at: Date): string | null => {
    const punched = punchFor(at);
    if (punched) return punched;
    if (
      afterHours &&
      at.getTime() >= afterHours.from.getTime() &&
      at.getTime() < afterHours.acceptUntil.getTime()
    ) {
      return afterHours.recordId;
    }
    return null;
  };

  // Nothing recorded after the person left is kept (overtime spec §4).
  // The points, steps and signals between the automatic check-out and the
  // overtime start (or the cut-off, when overtime hasn't started) count
  // only up to the moment the watch ended: the first two consecutive
  // points outside the work area, judged over what is already stored and
  // this batch together. Once the watch ended before this batch, none of
  // its items from that window are kept — so a phone that comes back online
  // hours later, or starts overtime after a trip away, can't hand over
  // the way there or back. Points of the overtime punch itself are not
  // part of the window.
  let watchAreas = areas;
  let keptUntil: Date | null = null;
  let watchOver = false;
  const watched = (at: Date, recordId: string | null) =>
    afterHours != null &&
    recordId === afterHours.recordId &&
    at.getTime() >= afterHours.from.getTime() &&
    at.getTime() < afterHours.acceptUntil.getTime();
  if (afterHours && times.some((t) => watched(new Date(t), dayFor(new Date(t))))) {
    const window = afterHours;
    const [storedAfter, found] = await Promise.all([
      db.routePoint.findMany({
        where: { tenantId, recordId: window.recordId, at: { gte: window.from, lt: window.acceptUntil } },
        orderBy: { at: "asc" },
        select: { at: true, lat: true, lng: true, accuracyM: true, isMocked: true },
      }),
      areas.length > 0 ? Promise.resolve(areas) : presenceAreasFor(tenantId, membershipId),
    ]);
    watchAreas = found;
    if (watchLeftAt(storedAfter, found)) {
      watchOver = true;
    } else {
      keptUntil = watchLeftAt(
        [...storedAfter, ...points.filter((p) => watched(p.at, dayFor(p.at)))],
        found,
      );
    }
  }
  const recordFor = (at: Date): string | null => {
    const recordId = dayFor(at);
    if (!watched(at, recordId)) return recordId;
    if (watchOver || (keptUntil && at.getTime() > keptUntil.getTime())) return null;
    return recordId;
  };

  const touched = new Set<string>();

  // Signals explain gaps even when recording can't happen, as long as the
  // company has asked for this person's route.
  if (recording && signals.length) {
    await db.routeSignal.createMany({
      data: signals.map((s) => {
        const recordId = recordFor(s.at);
        if (recordId) touched.add(recordId);
        return {
          tenantId,
          membershipId,
          recordId,
          at: s.at,
          kind: s.kind,
          detail: s.detail?.slice(0, 200) ?? null,
        };
      }),
      skipDuplicates: true,
    });
  }

  let accepted = 0;
  let afterHoursAccepted = false;
  if (recording && standing.consented && points.length) {
    const rows = points.flatMap((p) => {
      const recordId = recordFor(p.at);
      if (!recordId) return [];
      touched.add(recordId);
      if (afterHours && recordId === afterHours.recordId && p.at.getTime() >= afterHours.from.getTime()) {
        afterHoursAccepted = true;
      }
      return [
        {
          tenantId,
          membershipId,
          recordId,
          at: p.at,
          lat: p.lat,
          lng: p.lng,
          accuracyM: p.accuracyM,
          speedMps: p.speedMps,
          isMocked: p.isMocked,
          batteryPct: p.batteryPct,
          activity: p.activity,
        },
      ];
    });
    accepted = rows.length;
    if (rows.length) await db.routePoint.createMany({ data: rows, skipDuplicates: true });
  }
  if (recording && standing.consented && steps.length) {
    const rows = steps.flatMap((s) => {
      const recordId = recordFor(s.at);
      if (!recordId) return [];
      touched.add(recordId);
      return [{ tenantId, membershipId, recordId, at: s.at, steps: s.steps, headingDeg: s.headingDeg }];
    });
    if (rows.length) await db.routeStep.createMany({ data: rows, skipDuplicates: true });
  }

  let reason = standing.stopReason;
  // The watch had already ended: nothing of this batch was kept after hours.
  if (watchOver && standing.watch && !standing.day) reason = "checked_out";
  if (standing.watch && afterHours && afterHoursAccepted) {
    const latest = await latestAfterHours(tenantId, afterHours);
    if (watchEnded(latest, watchAreas)) {
      // Left the work area: the watch is over.
      reason = "checked_out";
    } else if (
      latest[0] &&
      pointInside(latest[0], watchAreas) === true &&
      now.getTime() >= afterHours.from.getTime() + afterHours.reminderMinutes * 60_000
    ) {
      await remindOvertimeOnce(session, afterHours.recordId, now);
    }
  }

  for (const recordId of touched) await refreshRouteDay(tenantId, recordId, now);
  purgeOldPointsLater(tenantId);

  return {
    accepted,
    dropped: input.points.length - accepted,
    tracking: reason ? "stop" : "continue",
    reason,
  };
}

/**
 * "Still at work? Start overtime", once per day: the day's policy snapshot
 * keeps when it was sent. The flag is written first, and only if the
 * record hasn't changed since it was read — so another upload's flag, the
 * overtime start or any other write is never overwritten — and the push
 * goes only after that write lands. A failure is logged, never thrown:
 * the upload has already been stored.
 */
async function remindOvertimeOnce(session: AppSession, recordId: string, now: Date): Promise<void> {
  const tenantId = session.tenant.id;
  try {
    const db = getDb();
    const record = await db.attendanceRecord.findFirst({
      where: { id: recordId, tenantId },
      select: { policySnapshot: true, updatedAt: true },
    });
    if (!record) return;
    const raw = record.policySnapshot;
    const snapshot = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    if (snapshot.overtimeReminderAt) return;
    const { count } = await db.attendanceRecord.updateMany({
      where: { id: recordId, tenantId, updatedAt: record.updatedAt },
      data: { policySnapshot: { ...snapshot, overtimeReminderAt: now.toISOString() } },
    });
    // Changed meanwhile: the next upload asks again.
    if (count === 0) return;
    await notify.overtimeReminder(tenantId, session.user.id);
  } catch (error) {
    console.error("[overtime] could not send the overtime reminder", { recordId, error });
  }
}

/** Everything one day's analysis needs, from the database. */
async function dayInputs(tenantId: string, recordId: string) {
  const db = getDb();
  const record = await db.attendanceRecord.findFirst({
    where: { id: recordId, tenantId },
    select: {
      id: true,
      membershipId: true,
      workDate: true,
      checkInAt: true,
      checkOutAt: true,
      punches: { orderBy: { sequence: "asc" }, select: { checkInAt: true, checkOutAt: true, kind: true } },
    },
  });
  if (!record || !record.checkInAt) return null;
  const first = record.punches[0]?.checkInAt ?? record.checkInAt;
  const open = record.punches.some((p) => p.checkOutAt === null);
  const lastOut = open ? null : (record.punches.at(-1)?.checkOutAt ?? record.checkOutAt);
  const breaks = record.punches.slice(1).flatMap((p, i) => {
    const prevOut = record.punches[i].checkOutAt;
    return prevOut ? [{ from: prevOut, to: p.checkInAt }] : [];
  });

  const [points, steps, signals, visits, branches, places, meta] = await Promise.all([
    db.routePoint.findMany({
      where: { tenantId, recordId },
      orderBy: { at: "asc" },
      select: {
        at: true,
        lat: true,
        lng: true,
        accuracyM: true,
        speedMps: true,
        isMocked: true,
        batteryPct: true,
        activity: true,
      },
    }),
    db.routeStep.findMany({
      where: { tenantId, recordId },
      orderBy: { at: "asc" },
      select: { at: true, steps: true, headingDeg: true },
    }),
    db.routeSignal.findMany({
      where: {
        tenantId,
        membershipId: record.membershipId,
        at: { gte: new Date(first.getTime() - 5 * 60_000), ...(lastOut ? { lte: lastOut } : {}) },
      },
      orderBy: { at: "asc" },
      select: { at: true, kind: true, detail: true },
    }),
    db.fieldVisit.findMany({
      where: { tenantId, trip: { recordId } },
      select: { arrivedAt: true, arriveLat: true, arriveLng: true, placeName: true },
    }),
    db.branch.findMany({
      where: { tenantId, isActive: true, lat: { not: null }, lng: { not: null } },
      select: { name: true, lat: true, lng: true, radiusM: true },
    }),
    db.fieldPlace.findMany({
      where: { tenantId, isActive: true },
      select: { name: true, lat: true, lng: true },
    }),
    loadAttendancePolicyMeta(tenantId),
  ]);

  // Only what a punch covers (with the same allowance as ingestRoute):
  // after-hours points from before an overtime punch are left out, so maps
  // and totals are as they were (overtime spec §6.8).
  const inPunch = (at: Date) =>
    record.punches.length === 0 ||
    record.punches.some(
      (p) =>
        at.getTime() >= p.checkInAt.getTime() &&
        (p.checkOutAt === null || at.getTime() <= p.checkOutAt.getTime() + CLOCK_AHEAD_MS),
    );

  const known: KnownSpot[] = [
    ...branches.map((b) => ({
      name: b.name,
      lat: b.lat!,
      lng: b.lng!,
      radiusM: effectiveRadiusM(b.radiusM, meta.radiusM),
    })),
    ...places.map((p) => ({ name: p.name, lat: p.lat, lng: p.lng, radiusM: PLACE_RADIUS_M })),
  ];

  return {
    record,
    checkInAt: first,
    checkOutAt: lastOut,
    breaks,
    punches: record.punches,
    points: points.filter((p) => inPunch(p.at)).map((p) => ({ ...p, activity: asActivity(p.activity) })),
    steps: steps.filter((s) => inPunch(s.at)),
    signals,
    known,
    visits: visits.map((v) => ({ at: v.arrivedAt, lat: v.arriveLat, lng: v.arriveLng, placeName: v.placeName })),
  };
}

const ACTIVITIES: readonly RouteActivity[] = ["still", "walking", "running", "cycling", "vehicle"];

function asActivity(value: string | null): RouteActivity | null {
  return ACTIVITIES.includes(value as RouteActivity) ? (value as RouteActivity) : null;
}

/**
 * Minutes outside the work area during the REGULAR punches, leaving out
 * field trips (out on company business): overtime spec §6.11. Null when
 * the person has no area to compare with.
 */
async function outsideAreaMinutes(
  tenantId: string,
  recordId: string,
  input: NonNullable<Awaited<ReturnType<typeof dayInputs>>>,
  now: Date,
): Promise<number | null> {
  const [areas, trips] = await Promise.all([
    presenceAreasFor(tenantId, input.record.membershipId),
    getDb().fieldTrip.findMany({ where: { tenantId, recordId }, select: { startedAt: true, endedAt: true } }),
  ]);
  if (areas.length === 0) return null;
  const tripSpans = trips.map((t) => ({ from: t.startedAt.getTime(), to: (t.endedAt ?? now).getTime() }));
  let minutes = 0;
  for (const punch of input.punches) {
    if (punch.kind !== "REGULAR") continue;
    const end = punch.checkOutAt ?? now;
    for (const piece of without({ from: punch.checkInAt.getTime(), to: end.getTime() }, tripSpans)) {
      minutes += classifyPresence({
        points: input.points,
        areas,
        from: new Date(piece.from),
        to: new Date(piece.to),
      }).outsideMinutes;
    }
  }
  return minutes;
}

/** `span` with every one of `holes` cut out of it. */
function without(span: { from: number; to: number }, holes: Array<{ from: number; to: number }>) {
  let pieces = span.to > span.from ? [span] : [];
  for (const hole of holes) {
    pieces = pieces.flatMap((p) => {
      if (hole.to <= p.from || hole.from >= p.to) return [p];
      return [
        ...(hole.from > p.from ? [{ from: p.from, to: hole.from }] : []),
        ...(hole.to < p.to ? [{ from: hole.to, to: p.to }] : []),
      ];
    });
  }
  return pieces;
}

/** Re-analyse a day and store its summary and last position. */
export async function refreshRouteDay(tenantId: string, recordId: string, now = new Date()): Promise<DayRoute | null> {
  const input = await dayInputs(tenantId, recordId);
  if (!input) return null;
  const route = analyseDay({ ...input, now });
  const outside = await outsideAreaMinutes(tenantId, recordId, input, now);
  const lastPoint = input.points.at(-1);
  const data = {
    tenantId,
    membershipId: input.record.membershipId,
    workDate: input.record.workDate,
    firstAt: input.points[0]?.at ?? null,
    lastAt: lastPoint?.at ?? null,
    lastLat: route.last?.lat ?? null,
    lastLng: route.last?.lng ?? null,
    lastAccuracyM: lastPoint?.accuracyM ?? null,
    lastBatteryPct: lastPoint?.batteryPct ?? null,
    pointCount: input.points.length,
    distanceM: route.totals.metres,
    movingSeconds: route.totals.movingSeconds,
    stoppedSeconds: route.totals.stoppedSeconds,
    gapSeconds: route.totals.gapSeconds,
    flagCount: route.flags.length,
    summary: toStoredSummary(route, { outsideAreaMinutes: outside }) as object,
    summarisedAt: now,
  };
  await getDb().routeDay.upsert({ where: { recordId }, create: { recordId, ...data }, update: data });
  return route;
}

const lastPurge = new Map<string, number>();

/** Delete points past retention, at most hourly per company, after the response. */
function purgeOldPointsLater(tenantId: string): void {
  const last = lastPurge.get(tenantId) ?? 0;
  if (Date.now() - last < 60 * 60_000) return;
  lastPurge.set(tenantId, Date.now());
  after(async () => {
    try {
      const cutoff = new Date(Date.now() - ROUTE_RETENTION_DAYS * 86_400_000);
      // Every day is summarised on each upload, so its summary outlives this.
      await getDb().routePoint.deleteMany({ where: { tenantId, at: { lt: cutoff } } });
      await getDb().routeStep.deleteMany({ where: { tenantId, at: { lt: cutoff } } });
      await getDb().routeSignal.deleteMany({ where: { tenantId, at: { lt: cutoff } } });
    } catch (error) {
      console.error("[route:purge-failed]", error);
    }
  });
}

export interface DayRouteView {
  recordId: string;
  checkInAt: Date;
  checkOutAt: Date | null;
  route: DayRoute;
  /** The points are gone (past retention): summary only, no line. */
  summaryOnly: boolean;
  lastBatteryPct: number | null;
  /** Was the company recording this person's route on this day at all? */
  recorded: boolean;
  /** Reached taps that day, for the map. */
  visits: Array<{ at: Date; lat: number | null; lng: number | null; placeName: string }>;
}

/**
 * One person's route for one day, or null when they didn't check in.
 * The caller has already checked the viewer may see this person.
 */
export async function loadDayRoute(
  session: AppSession,
  membershipId: string,
  workDate: Date,
  now = new Date(),
): Promise<DayRouteView | null> {
  const tenantId = session.tenant.id;
  const record = await getDb().attendanceRecord.findUnique({
    where: { tenantId_membershipId_workDate: { tenantId, membershipId, workDate } },
    select: { id: true, routeDay: { select: { summary: true, lastBatteryPct: true, pointCount: true } } },
  });
  if (!record) return null;
  const input = await dayInputs(tenantId, record.id);
  if (!input) return null;

  const [member, companyOn] = await Promise.all([
    getDb().tenantMembership.findUnique({ where: { id: membershipId }, select: { role: { select: { key: true } } } }),
    routeTrackingOn(session),
  ]);
  const enrolledNow = companyOn && Boolean(member && trackedRole(member.role.key));
  const hadData = input.points.length > 0 || input.signals.length > 0 || Boolean(record.routeDay);

  let route: DayRoute;
  let summaryOnly = false;
  if (input.points.length === 0 && record.routeDay?.pointCount) {
    const stored = fromStoredSummary(record.routeDay.summary);
    route = analyseDay({ ...input, now });
    if (stored) {
      route = { ...route, segments: stored.segments, flags: stored.flags, path: [] };
      summaryOnly = true;
    }
  } else {
    route = analyseDay({ ...input, now });
  }

  if (session.membership.id !== membershipId) {
    await recordAuditEvent(session, {
      action: "route.viewed",
      entityType: "attendance_record",
      entityId: record.id,
      metadata: { membershipId, workDate: workDate.toISOString().slice(0, 10) },
    });
  }

  return {
    recordId: record.id,
    checkInAt: input.checkInAt,
    checkOutAt: input.checkOutAt,
    route,
    summaryOnly,
    lastBatteryPct: record.routeDay?.lastBatteryPct ?? null,
    recorded: hadData || enrolledNow,
    visits: input.visits,
  };
}

export interface TeamRouteRow {
  member: TeamMember;
  enrolled: boolean;
  status: LiveStatus;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  last: { lat: number; lng: number; at: Date } | null;
  batteryPct: number | null;
  distanceM: number;
  flagCount: number;
}

const STATUS_ORDER: Record<LiveStatus, number> = {
  offline: 0,
  not_sharing: 1,
  moving: 2,
  stopped: 3,
  checked_out: 4,
  not_checked_in: 5,
};

/**
 * Everyone in scope whose route is recorded, for the team map: where they
 * were last seen on `dateKey`. Problems first, then people out and about.
 */
export async function loadTeamRoutes(
  session: AppSession,
  scope: TeamScope,
  policy: FieldVisitsPolicy,
  dateKey: string,
  departmentId?: string | null,
  now = new Date(),
): Promise<{ rows: TeamRouteRow[]; team: Array<TeamMember & { enrolled: boolean }> }> {
  const tenantId = session.tenant.id;
  // Everyone but owners is tracked, whoever the rules let record visits:
  // loadTeam already leaves owners out, so it is asked as if all record.
  const team = await loadTeam(session, scope, { ...policy, recorders: { mode: "ALL", departmentIds: [] } }, departmentId);
  if (team.length === 0) return { rows: [], team: [] };
  const ids = team.map((m) => m.membershipId);
  const workDate = new Date(`${dateKey}T00:00:00.000Z`);
  const [companyOn, records] = await Promise.all([
    routeTrackingOn(session),
    getDb().attendanceRecord.findMany({
      where: { tenantId, workDate, membershipId: { in: ids } },
      select: {
        membershipId: true,
        checkInAt: true,
        checkOutAt: true,
        punches: { select: { checkOutAt: true } },
        routeDay: true,
      },
    }),
  ]);
  const enrolledIds = new Set(companyOn ? ids : []);
  const today = dateKeyIn(now, session.tenant.timezone) === dateKey;

  const rows = team
    .filter((m) => enrolledIds.has(m.membershipId) || records.some((r) => r.membershipId === m.membershipId && r.routeDay))
    .map((member): TeamRouteRow => {
      const record = records.find((r) => r.membershipId === member.membershipId) ?? null;
      const day = record?.routeDay ?? null;
      const stillOpen = Boolean(record?.punches.some((p) => p.checkOutAt === null));
      const summary = fromStoredSummary(day?.summary);
      const lastKind = summary?.segments.filter((s) => s.kind !== "gap").at(-1)?.kind ?? null;
      return {
        member,
        enrolled: enrolledIds.has(member.membershipId),
        status: liveStatus({
          checkedIn: Boolean(record?.checkInAt),
          checkedOut: !today || !stillOpen,
          lastAt: day?.lastAt ?? null,
          lastSegment: lastKind,
          now,
        }),
        checkInAt: record?.checkInAt ?? null,
        checkOutAt: stillOpen ? null : (record?.checkOutAt ?? null),
        last: day?.lastLat != null && day.lastLng != null && day.lastAt ? { lat: day.lastLat, lng: day.lastLng, at: day.lastAt } : null,
        batteryPct: day?.lastBatteryPct ?? null,
        distanceM: day?.distanceM ?? 0,
        flagCount: day?.flagCount ?? 0,
      };
    })
    .sort(
      (a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        b.flagCount - a.flagCount ||
        a.member.name.localeCompare(b.member.name),
    );

  return { rows, team: team.map((m) => ({ ...m, enrolled: enrolledIds.has(m.membershipId) })) };
}
