import "server-only";

import { after } from "next/server";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import type { AppSession } from "@/lib/auth/types";
import { consentStandings } from "@/lib/consent/record";
import { isVisitStale } from "@/lib/attendance/policy";
import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";
import { loadAttendancePolicyMeta } from "@/lib/attendance/service";
import { effectiveRadiusM } from "@/lib/attendance/policy";
import { fieldVisitsReady } from "@/lib/field-visits/service";
import { mayRecordVisits, type FieldVisitsPolicy } from "@/lib/field-visits/policy";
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

/** Should this person's phone be recording right now, and if not, why not. */
export async function routeStanding(session: AppSession, now = new Date()): Promise<RouteStanding> {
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
  const [ready, member, consented, day] = await Promise.all([
    fieldVisitsReady(session),
    getDb().tenantMembership.findUnique({ where: { id: membershipId }, select: { routeTracking: true } }),
    workRouteConsented(session),
    openPunch(tenantId, membershipId, now),
  ]);
  const companyOn = Boolean(ready?.policy.routeTracking);
  const enrolled = companyOn && Boolean(member?.routeTracking) && session.membership.roleKey !== "OWNER";
  const stopReason: StopReason | null = !companyOn
    ? "company_off"
    : !enrolled
      ? "not_enrolled"
      : !consented
        ? "no_consent"
        : !day
          ? "checked_out"
          : null;
  return { companyOn, enrolled, consented, day, stopReason };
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
 * still land on their own day — and anything outside every punch is
 * dropped. A batch sent twice is stored once.
 */
export async function ingestRoute(
  session: AppSession,
  input: { points: PointInput[]; signals: SignalInput[]; steps?: StepInput[] },
  now = new Date(),
): Promise<IngestResult> {
  const tenantId = session.tenant.id;
  const membershipId = session.membership.id;
  const db = getDb();
  const standing = await routeStanding(session, now);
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
  const recordFor = (at: Date): string | null => {
    for (const p of punches) {
      const end = p.checkOutAt ?? (isVisitStale(p.checkInAt, now) ? null : now);
      if (end && at.getTime() >= p.checkInAt.getTime() && at.getTime() <= end.getTime() + CLOCK_AHEAD_MS) {
        return p.recordId;
      }
    }
    return null;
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
  if (recording && standing.consented && points.length) {
    const rows = points.flatMap((p) => {
      const recordId = recordFor(p.at);
      if (!recordId) return [];
      touched.add(recordId);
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

  for (const recordId of touched) await refreshRouteDay(tenantId, recordId, now);
  purgeOldPointsLater(tenantId);

  return {
    accepted,
    dropped: input.points.length - accepted,
    tracking: standing.stopReason ? "stop" : "continue",
    reason: standing.stopReason,
  };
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
      punches: { orderBy: { sequence: "asc" }, select: { checkInAt: true, checkOutAt: true } },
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
    points: points.map((p) => ({ ...p, activity: asActivity(p.activity) })),
    steps,
    signals,
    known,
    visits: visits.map((v) => ({ at: v.arrivedAt, lat: v.arriveLat, lng: v.arriveLng, placeName: v.placeName })),
  };
}

const ACTIVITIES: readonly RouteActivity[] = ["still", "walking", "running", "cycling", "vehicle"];

function asActivity(value: string | null): RouteActivity | null {
  return ACTIVITIES.includes(value as RouteActivity) ? (value as RouteActivity) : null;
}

/** Re-analyse a day and store its summary and last position. */
export async function refreshRouteDay(tenantId: string, recordId: string, now = new Date()): Promise<DayRoute | null> {
  const input = await dayInputs(tenantId, recordId);
  if (!input) return null;
  const route = analyseDay({ ...input, now });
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
    summary: toStoredSummary(route) as object,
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

  const [member, ready] = await Promise.all([
    getDb().tenantMembership.findUnique({ where: { id: membershipId }, select: { routeTracking: true } }),
    fieldVisitsReady(session),
  ]);
  const enrolledNow = Boolean(ready?.policy.routeTracking && member?.routeTracking);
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
  const team = await loadTeam(session, scope, policy, departmentId);
  if (team.length === 0) return { rows: [], team: [] };
  const ids = team.map((m) => m.membershipId);
  const workDate = new Date(`${dateKey}T00:00:00.000Z`);
  const [members, records] = await Promise.all([
    getDb().tenantMembership.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, routeTracking: true } }),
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
  const enrolledIds = new Set(policy.routeTracking ? members.filter((m) => m.routeTracking).map((m) => m.id) : []);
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

/**
 * Switch route tracking on or off for one person. Only people who see
 * everyone's field visits may; owners are never tracked.
 */
export async function setRouteTracking(
  session: AppSession,
  membershipId: string,
  enabled: boolean,
  policy: FieldVisitsPolicy,
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  if (!session.permissions.has("fieldvisits.view")) {
    return { ok: false, error: "Only people who see everyone's field visits can choose who is tracked." };
  }
  const db = getDb();
  const member = await db.tenantMembership.findFirst({
    where: { id: membershipId, tenantId: session.tenant.id, status: "ACTIVE" },
    select: { id: true, routeTracking: true, departmentId: true, role: { select: { key: true } }, user: { select: { displayName: true } } },
  });
  if (!member) return { ok: false, error: "That person isn't in your company." };
  if (enabled && !mayRecordVisits({ roleKey: member.role.key, departmentId: member.departmentId }, policy)) {
    return { ok: false, error: `${member.user.displayName} doesn't record field visits, so their route can't be tracked.` };
  }
  if (member.routeTracking !== enabled) {
    await db.$transaction(async (tx) => {
      await tx.tenantMembership.update({ where: { id: member.id }, data: { routeTracking: enabled } });
      await recordAuditEvent(
        session,
        {
          action: "route.tracking_switched",
          entityType: "tenant_membership",
          entityId: member.id,
          before: { routeTracking: member.routeTracking },
          after: { routeTracking: enabled },
        },
        tx,
      );
    });
  }
  return { ok: true, name: member.user.displayName };
}
