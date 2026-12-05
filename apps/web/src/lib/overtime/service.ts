import "server-only";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db";
import type { AppSession } from "@/lib/auth/types";
import { recordAuditEvent, recordSystemAuditEvent } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { getPolicy } from "@/lib/policies";
import { raiseActionRequest } from "@/lib/actions/service";
import { clearActionRequest, SUBJECT } from "@/lib/actions/raise";
import { ALREADY_DECIDED } from "@/lib/authz/approvals";
import { seesWholeCompany } from "@/lib/authz/scope";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { isFeatureOn } from "@/lib/authz/flags";
import { loadAttendancePolicyMeta } from "@/lib/attendance/service";
import { overtimeHref, overtimeNeedsAction } from "./screens";
import {
  candidateBranches,
  effectiveRadiusM,
  formatClockTime,
  formatDuration,
  momentInTimezone,
  type BranchPolicy,
} from "@/lib/attendance/policy";
import {
  approvedMinutesRefusal,
  classifyPresence,
  effectiveRate,
  overtimeAmount,
  readWorkPolicy,
  type PresenceArea,
  type WorkPolicy,
} from "./policy";

/**
 * Overtime — the server side of spec 2026-12-05-overtime-design §6.4–§6.7.
 *
 * One module for every caller: the web check-in and check-out actions, the
 * phone's punch API, the lazy cut-off settle, the overtime API and the
 * admin screen all come here, so they cannot disagree.
 *
 * - Starting writes the OVERTIME punch and the PENDING request together,
 *   then tells the people who may approve it (a tile and a bell).
 * - Finishing records the minutes inside, outside and unknown from the
 *   route points. An approval given while it ran gets its minutes then.
 * - Deciding follows leave: the first decision wins, rejecting needs a
 *   reason, nobody decides their own.
 *
 * Every query is filtered by tenant.
 */

const PAGE = "/admin/attendance/overtime";

/* ------------------------------------------------------------------------
 * Policy, rates and areas
 * --------------------------------------------------------------------- */

/** The company's working-hours and overtime settings. */
export async function loadWorkPolicy(tenantId: string): Promise<WorkPolicy> {
  return readWorkPolicy(await getPolicy<Record<string, unknown>>(tenantId, "attendance"));
}

function toNumber(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The person's own overtime rate, or null for the company rate. */
async function personRate(tenantId: string, membershipId: string): Promise<number | null> {
  const member = await getDb().tenantMembership.findFirst({
    where: { id: membershipId, tenantId },
    select: { overtimeRatePerHour: true },
  });
  return toNumber(member?.overtimeRatePerHour);
}

interface Pay {
  approvedMinutes: number;
  ratePerHour: number;
  amount: number;
}

/** Approved minutes, the rate used and the amount, ready to store. */
async function pay(
  tenantId: string,
  membershipId: string,
  minutes: number,
  policy: WorkPolicy,
): Promise<Pay> {
  const rate = effectiveRate(policy, await personRate(tenantId, membershipId));
  return { approvedMinutes: minutes, ratePerHour: rate, amount: overtimeAmount(minutes, rate) };
}

/** What an approval given while it ran is worth: the time inside, or 0 under the minimum. */
function minutesAtFinish(insideMinutes: number, policy: WorkPolicy): number {
  return insideMinutes >= policy.overtimeMinimumMinutes ? insideMinutes : 0;
}

/**
 * Where the person may be counted as at work: their home location, plus
 * every active location when they may check in at any (the per-person
 * setting and the company's `any_branch_check_in` switch, as at check-in).
 * Only locations with coordinates count, each with its effective radius.
 */
export async function presenceAreasFor(tenantId: string, membershipId: string): Promise<PresenceArea[]> {
  const db = getDb();
  const member = await db.tenantMembership.findFirst({
    where: { id: membershipId, tenantId },
    select: {
      userId: true,
      canCheckInAtAnyBranch: true,
      branch: { select: { id: true, name: true, lat: true, lng: true, radiusM: true } },
    },
  });
  if (!member) return [];

  const { radiusM: companyRadiusM } = await loadAttendancePolicyMeta(tenantId);
  const toPolicy = (b: {
    id: string;
    name: string;
    lat: number | null;
    lng: number | null;
    radiusM: number | null;
  }): BranchPolicy => ({
    id: b.id,
    name: b.name,
    lat: b.lat,
    lng: b.lng,
    radiusM: effectiveRadiusM(b.radiusM, companyRadiusM),
  });

  // No session here (the cut-off settle runs for anyone), so the company
  // switch is read straight from its entitlements.
  const anyBranchFeatureOn = member.canCheckInAtAnyBranch
    ? isFeatureOn(await loadEntitlements(tenantId, member.userId), "ATTENDANCE", "any_branch_check_in")
    : false;
  const activeBranches =
    member.canCheckInAtAnyBranch && anyBranchFeatureOn
      ? (
          await db.branch.findMany({
            where: { tenantId, isActive: true },
            select: { id: true, name: true, lat: true, lng: true, radiusM: true },
          })
        ).map(toPolicy)
      : [];

  return candidateBranches({
    homeBranch: member.branch ? toPolicy(member.branch) : null,
    activeBranches,
    canCheckInAtAnyBranch: member.canCheckInAtAnyBranch,
    anyBranchFeatureOn,
  }).flatMap((b) =>
    b.lat != null && b.lng != null ? [{ lat: b.lat, lng: b.lng, radiusM: b.radiusM }] : [],
  );
}

/* ------------------------------------------------------------------------
 * Who decides
 * --------------------------------------------------------------------- */

/** Asked company-wide, besides the person's own manager and head. */
const ASKED_ROLES = ["HR", "OWNER"];

/**
 * Who is asked to approve: the person's reporting manager, the head of
 * their department, every active HR member and every active owner. Each
 * once, and never the person themselves.
 */
export async function overtimeApprovers(
  tenantId: string,
  membershipId: string,
): Promise<Array<{ membershipId: string; userId: string; adminAccess: boolean }>> {
  const db = getDb();
  const subject = await db.tenantMembership.findFirst({
    where: { id: membershipId, tenantId },
    select: {
      userId: true,
      reportingToId: true,
      department: { select: { headId: true, isActive: true } },
    },
  });
  if (!subject) return [];

  const line = [
    subject.reportingToId,
    subject.department?.isActive ? subject.department.headId : null,
  ].filter((id): id is string => Boolean(id));

  const rows = await db.tenantMembership.findMany({
    where: {
      tenantId,
      status: "ACTIVE",
      OR: [{ id: { in: line } }, { role: { key: { in: ASKED_ROLES } } }],
    },
    select: {
      id: true,
      userId: true,
      // Whether their role opens the admin area: where their link leads.
      role: { select: { permissions: { where: { permission: { key: "admin.access" } }, select: { permissionId: true } } } },
    },
  });

  const seen = new Set<string>();
  const result: Array<{ membershipId: string; userId: string; adminAccess: boolean }> = [];
  for (const row of rows) {
    if (row.id === membershipId || row.userId === subject.userId) continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    result.push({
      membershipId: row.id,
      userId: row.userId,
      adminAccess: (row.role?.permissions.length ?? 0) > 0,
    });
  }
  return result;
}

export const OWN_OVERTIME = "You can't decide your own overtime. Another approver has to.";
export const NOT_THEIR_APPROVER =
  "Only their manager, their department head, HR or an admin can decide this overtime.";

/**
 * Why the session may not decide this person's overtime, or null. Owner,
 * Super Admin, Admin and HR decide anyone's; otherwise only the person's
 * reporting manager or the head of their department. Never their own,
 * owners included.
 */
export async function overtimeDecisionRefusal(
  session: AppSession,
  subjectMembershipId: string,
): Promise<string | null> {
  if (subjectMembershipId === session.membership.id) return OWN_OVERTIME;
  if (seesWholeCompany(session.membership.roleKey)) return null;
  const subject = await getDb().tenantMembership.findFirst({
    where: { id: subjectMembershipId, tenantId: session.tenant.id },
    select: { reportingToId: true, department: { select: { headId: true, isActive: true } } },
  });
  if (!subject) return NOT_THEIR_APPROVER;
  if (subject.reportingToId === session.membership.id) return null;
  if (subject.department?.isActive && subject.department.headId === session.membership.id) {
    return null;
  }
  return NOT_THEIR_APPROVER;
}

/* ------------------------------------------------------------------------
 * Start and finish
 * --------------------------------------------------------------------- */

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/**
 * Start overtime on a day the automatic check-out closed. The caller has
 * already decided the person may (overtimeIntent: inside the area, inside
 * the window, none yet today). The punch and the request are written
 * together, and the day is open again until the person checks out.
 */
export async function startOvertime(
  session: AppSession,
  i: {
    recordId: string;
    at: Date;
    /** The device's own time for the tap, kept as evidence. */
    clientAt: Date | null;
    /** Captured offline and sent later (web queue); an online phone punch is not. */
    offline: boolean;
    coords: { lat: number; lng: number; accuracyM?: number | null } | null;
    distanceM: number | null;
    branchId: string | null;
    from: Date;
  },
): Promise<{ punchId: string; requestId: string }> {
  const db = getDb();
  const tenantId = session.tenant.id;
  const membershipId = session.membership.id;

  const { punchId, requestId } = await db.$transaction(async (tx) => {
    // The person's own day only: anything else matches nothing, and
    // throwing undoes the whole start.
    const reopened = await tx.attendanceRecord.updateMany({
      where: { id: i.recordId, tenantId, membershipId },
      data: {
        // The day is open again; the next check-out sets these.
        checkOutAt: null,
        checkOutClientAt: null,
        checkOutLat: null,
        checkOutLng: null,
        checkOutOutcome: null,
      },
    });
    if (reopened.count === 0) throw new Error("That attendance day isn't yours.");

    const sequence = (await tx.attendancePunch.count({ where: { recordId: i.recordId } })) + 1;
    const punch = await tx.attendancePunch.create({
      data: {
        tenantId,
        recordId: i.recordId,
        sequence,
        kind: "OVERTIME",
        checkInAt: i.at,
        checkInClientAt: i.clientAt,
        checkInLat: i.coords?.lat ?? null,
        checkInLng: i.coords?.lng ?? null,
        checkInAccuracyM: i.coords?.accuracyM ?? null,
        checkInDistanceM: i.distanceM,
        // Overtime only starts inside the work area (overtimeIntent).
        checkInOutcome: "INSIDE",
        offlineCaptured: i.offline,
        branchId: i.branchId,
      },
    });
    const request = await tx.overtimeRequest.create({
      data: {
        tenantId,
        membershipId,
        recordId: i.recordId,
        punchId: punch.id,
        fromAt: i.from,
        punchInAt: i.at,
        status: "PENDING",
      },
    });
    return { punchId: punch.id, requestId: request.id };
  });

  const timezone = session.tenant.timezone;
  await recordAuditEvent(session, {
    action: "attendance.overtime_started",
    entityType: "overtime_request",
    entityId: requestId,
    after: {
      recordId: i.recordId,
      punchId,
      fromAt: i.from.toISOString(),
      punchInAt: i.at.toISOString(),
      branchId: i.branchId,
    },
  });

  const name = session.user.displayName;
  const approvers = await overtimeApprovers(tenantId, membershipId);
  await raiseActionRequest({
    tenantId,
    kind: "OVERTIME_REQUEST",
    subjectType: SUBJECT.overtime,
    subjectId: requestId,
    aboutMembershipId: membershipId,
    title: `${name} — overtime to approve`,
    body: `Started at ${formatClockTime(i.at, timezone)}. Overtime counts from ${formatClockTime(i.from, timezone)}.`,
    // Stored once for every recipient; each viewer's tile is pointed at a
    // page they can open when tiles are read (loadActionTiles → overtimeHref).
    href: overtimeHref(requestId, true),
    actorUserId: session.user.id,
    recipients: approvers.map((a) => ({
      userId: a.userId,
      reason: `You can approve ${firstName(name)}'s overtime.`,
    })),
  });
  await notify.overtimeStarted(
    tenantId,
    approvers.map((a) => ({ userId: a.userId, href: overtimeHref(requestId, a.adminAccess) })),
    name,
    i.at,
    timezone,
  );

  return { punchId, requestId };
}

/**
 * An approved request whose overtime has finished but has no minutes yet
 * gets them now. Run after either write (the finish, or an approval while
 * it ran), so whichever of the two lands second fills them.
 */
export async function fillApprovedMinutes(tenantId: string, requestId: string): Promise<void> {
  const db = getDb();
  const request = await db.overtimeRequest.findFirst({
    where: { id: requestId, tenantId, status: "APPROVED", approvedMinutes: null, toAt: { not: null } },
    select: { membershipId: true, insideMinutes: true },
  });
  if (!request) return;
  const policy = await loadWorkPolicy(tenantId);
  const minutes = minutesAtFinish(request.insideMinutes ?? 0, policy);
  await db.overtimeRequest.updateMany({
    where: { id: requestId, tenantId, status: "APPROVED", approvedMinutes: null },
    data: await pay(tenantId, request.membershipId, minutes, policy),
  });
}

/**
 * Finish overtime once its punch has been closed — by the person checking
 * out, or by the cut-off. Records the minutes inside, outside and unknown
 * from the route points in [fromAt, toAt]. Doing it twice changes nothing.
 * A rejected request keeps its minutes for the record but never gets
 * approved minutes.
 */
export async function finishOvertime(
  tenantId: string,
  requestId: string,
  toAt: Date,
  closedBy: "PERSON" | "CUTOFF",
): Promise<void> {
  const db = getDb();
  const request = await db.overtimeRequest.findFirst({
    where: { id: requestId, tenantId },
    select: {
      id: true,
      membershipId: true,
      fromAt: true,
      toAt: true,
      status: true,
      approvedMinutes: true,
    },
  });
  if (!request || request.toAt) return;

  // Never before it began, whatever the closing time says.
  const end = toAt < request.fromAt ? request.fromAt : toAt;
  const [points, areas] = await Promise.all([
    db.routePoint.findMany({
      where: { tenantId, membershipId: request.membershipId, at: { gte: request.fromAt, lte: end } },
      select: { at: true, lat: true, lng: true, accuracyM: true, isMocked: true },
      orderBy: { at: "asc" },
    }),
    presenceAreasFor(tenantId, request.membershipId),
  ]);
  const presence = classifyPresence({ points, areas, from: request.fromAt, to: end });

  let approved: Pay | null = null;
  if (request.status === "APPROVED" && request.approvedMinutes == null) {
    const policy = await loadWorkPolicy(tenantId);
    approved = await pay(
      tenantId,
      request.membershipId,
      minutesAtFinish(presence.insideMinutes, policy),
      policy,
    );
  }

  const written = await db.overtimeRequest.updateMany({
    where: { id: request.id, tenantId, toAt: null },
    data: { toAt: end, closedBy, ...presence, ...(approved ?? {}) },
  });
  if (written.count === 0) return; // finished meanwhile by another caller

  // Approved between the read and the write above: the minutes come now.
  if (!approved) await fillApprovedMinutes(tenantId, request.id);

  await recordSystemAuditEvent(tenantId, {
    action: "attendance.overtime_finished",
    entityType: "overtime_request",
    entityId: request.id,
    after: {
      toAt: end.toISOString(),
      closedBy,
      ...presence,
      ...(approved ? { approvedMinutes: approved.approvedMinutes, amount: approved.amount } : {}),
    },
  });
}

/* ------------------------------------------------------------------------
 * Deciding
 * --------------------------------------------------------------------- */

/** What kind of no: lets the phone API pick a status without reading the words. */
export type DecideRefusalCode = "INVALID" | "FORBIDDEN" | "CONFLICT" | "NOT_FOUND";

export type DecideResult =
  | { ok: true; message: string }
  | { ok: false; error: string; code?: DecideRefusalCode };

/** "5 Dec" for a stored work date (a date-only column, so read in UTC). */
function dateLabel(workDate: Date): string {
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }).format(
    workDate,
  );
}

/**
 * Approve or reject. Approving finished overtime may set the minutes
 * (default: the time inside; at most how long it lasted; never under the
 * minimum). Approving running overtime takes no minutes: they are filled
 * at the finish. Rejecting needs a reason, and may happen while it runs.
 */
export async function decideOvertime(
  session: AppSession,
  i: { requestId: string; decision: "APPROVED" | "REJECTED"; minutes?: number; reason?: string },
): Promise<DecideResult> {
  const reason = i.reason?.trim() || undefined;
  if (i.decision === "REJECTED" && !reason) {
    return { ok: false, error: "Rejecting needs a reason.", code: "INVALID" };
  }

  const db = getDb();
  const tenantId = session.tenant.id;
  const request = await db.overtimeRequest.findFirst({
    where: { id: i.requestId, tenantId },
    include: {
      membership: { select: { userId: true, user: { select: { displayName: true } } } },
      record: { select: { workDate: true } },
    },
  });
  if (!request) return { ok: false, error: "That overtime is no longer available.", code: "NOT_FOUND" };

  const refusal = await overtimeDecisionRefusal(session, request.membershipId);
  if (refusal) return { ok: false, error: refusal, code: "FORBIDDEN" };
  if (request.status !== "PENDING") return { ok: false, error: ALREADY_DECIDED, code: "CONFLICT" };

  let approved: Pay | null = null;
  if (i.decision === "APPROVED" && request.toAt) {
    const policy = await loadWorkPolicy(tenantId);
    // The time inside is rounded to the minute; the default never exceeds
    // the whole minutes the overtime lasted, which is the most allowed.
    const lasted = Math.floor((request.toAt.getTime() - request.fromAt.getTime()) / 60_000);
    const minutes = i.minutes ?? Math.min(request.insideMinutes ?? 0, lasted);
    const wrong = approvedMinutesRefusal({
      minutes,
      fromAt: request.fromAt,
      toAt: request.toAt,
      minimum: policy.overtimeMinimumMinutes,
    });
    if (wrong) return { ok: false, error: wrong, code: "INVALID" };
    approved = await pay(tenantId, request.membershipId, minutes, policy);
  }

  // Conditional on the request still waiting: of two approvers pressing at
  // once, exactly one write lands, and nothing else happens for the other.
  const written = await db.overtimeRequest.updateMany({
    where: { id: request.id, tenantId, status: "PENDING" },
    data: {
      status: i.decision,
      decidedById: session.membership.id,
      decidedAt: new Date(),
      decisionReason: reason ?? null,
      ...(approved ?? {}),
    },
  });
  if (written.count === 0) return { ok: false, error: ALREADY_DECIDED, code: "CONFLICT" };

  // Approved while running: if it finished meanwhile, the minutes come now.
  if (i.decision === "APPROVED" && !request.toAt) await fillApprovedMinutes(tenantId, request.id);

  await recordAuditEvent(session, {
    action: `attendance.overtime_${i.decision.toLowerCase()}`,
    entityType: "overtime_request",
    entityId: request.id,
    reason,
    before: { status: request.status },
    after: { status: i.decision, running: !request.toAt, ...(approved ?? {}) },
  });

  await clearActionRequest(session, SUBJECT.overtime, request.id, i.decision);

  await notify.overtimeDecision(
    session,
    request.membership.userId,
    i.decision,
    approved?.approvedMinutes ?? null,
    dateLabel(request.record.workDate),
    reason,
  );

  revalidatePath(PAGE);
  // The Team overtime section of the approver's own Attendance page.
  revalidatePath("/attendance");

  const name = request.membership.user.displayName;
  if (i.decision === "REJECTED") return { ok: true, message: `Rejected. ${name} has been told why.` };
  if (approved) {
    return { ok: true, message: `Approved ${formatDuration(approved.approvedMinutes)} of overtime for ${name}.` };
  }
  return { ok: true, message: `Approved. ${name}'s minutes are counted when the overtime ends.` };
}

/* ------------------------------------------------------------------------
 * Lists
 * --------------------------------------------------------------------- */

export interface OvertimeView {
  id: string;
  membershipId: string;
  name: string;
  workDate: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  running: boolean;
  fromAt: string;
  punchInAt: string;
  toAt: string | null;
  insideMinutes: number | null;
  outsideMinutes: number | null;
  unknownMinutes: number | null;
  approvedMinutes: number | null;
  ratePerHour: number | null;
  amount: number | null;
  decidedByName: string | null;
  decisionReason: string | null;
  canDecide: boolean;
  /** Still waiting on something before payroll: a decision, or minutes (overtimeNeedsAction). */
  needsAction: boolean;
}

/**
 * Is the Overtime tab shown on Attendance? While overtime is on, and —
 * once it is switched off — while any request still waits on a decision
 * or on its minutes, so those can still be found and settled before
 * payroll (final review T9).
 */
export async function overtimeTabVisible(tenantId: string, policy: WorkPolicy | null): Promise<boolean> {
  if (policy?.overtimeEnabled) return true;
  const waiting = await getDb().overtimeRequest.count({
    where: { tenantId, OR: [{ status: "PENDING" }, { status: "APPROVED", approvedMinutes: null }] },
  });
  return waiting > 0;
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** [start of the month, start of the next) in the company's timezone; null if not YYYY-MM. */
export function monthRange(month: string, timezone: string): { gte: Date; lt: Date } | null {
  const m = MONTH.exec(month);
  if (!m) return null;
  const year = Number(m[1]);
  const mon = Number(m[2]);
  const next = mon === 12 ? `${year + 1}-01-01` : `${year}-${String(mon + 1).padStart(2, "0")}-01`;
  return {
    gte: momentInTimezone(`${m[1]}-${m[2]}-01`, 0, timezone),
    lt: momentInTimezone(next, 0, timezone),
  };
}

/**
 * The session's own overtime ("mine"), or the overtime they may decide
 * ("team": everyone else's for company-wide roles, otherwise the people
 * who report to them directly or whose department they head), for one
 * month — the team view adds every request still waiting on something
 * from any month (needsAction). Money is shown on their own and to
 * company-wide roles only.
 */
export async function listOvertime(
  session: AppSession,
  i: { view: "mine" | "team"; month: string },
): Promise<OvertimeView[]> {
  const range = monthRange(i.month, session.tenant.timezone);
  if (!range) return [];
  const me = session.membership.id;
  const wide = seesWholeCompany(session.membership.roleKey);

  const who =
    i.view === "mine"
      ? { membershipId: me }
      : wide
        ? { membershipId: { not: me } }
        : {
            membershipId: { not: me },
            membership: {
              OR: [{ reportingToId: me }, { department: { headId: me, isActive: true } }],
            },
          };

  // The team view also carries every request still waiting on something,
  // whatever month it began in: last month's pending requests must not
  // vanish on the 1st, exactly when payroll is blocked by them.
  const when =
    i.view === "team"
      ? { OR: [{ fromAt: range }, { status: "PENDING" as const }, { status: "APPROVED" as const, approvedMinutes: null }] }
      : { fromAt: range };
  const rows = await getDb().overtimeRequest.findMany({
    where: { tenantId: session.tenant.id, ...when, ...who },
    include: {
      membership: { select: { user: { select: { displayName: true } } } },
      decidedBy: { select: { user: { select: { displayName: true } } } },
      record: { select: { workDate: true } },
    },
    orderBy: { fromAt: "desc" },
  });

  const showMoney = i.view === "mine" || wide;
  return rows.map((r) => ({
    id: r.id,
    membershipId: r.membershipId,
    name: r.membership.user.displayName,
    workDate: r.record.workDate.toISOString().slice(0, 10),
    status: r.status,
    running: r.toAt == null,
    fromAt: r.fromAt.toISOString(),
    punchInAt: r.punchInAt.toISOString(),
    toAt: r.toAt ? r.toAt.toISOString() : null,
    insideMinutes: r.insideMinutes,
    outsideMinutes: r.outsideMinutes,
    unknownMinutes: r.unknownMinutes,
    approvedMinutes: r.approvedMinutes,
    ratePerHour: showMoney ? toNumber(r.ratePerHour) : null,
    amount: showMoney ? toNumber(r.amount) : null,
    decidedByName: r.decidedBy?.user.displayName ?? null,
    decisionReason: r.decisionReason,
    canDecide: i.view === "team" && r.status === "PENDING" && r.membershipId !== me,
    needsAction: overtimeNeedsAction(r),
  }));
}

interface SummaryRow {
  membershipId: string;
  name: string;
  employeeCode: string | null;
  approvedMinutes: number;
  ratePerHour: number;
  amount: number;
  pending: number;
}

/**
 * Per person for one month: approved minutes, rate and amount, and how
 * many are still waiting. Company-wide roles only; anyone else gets an
 * empty summary. The amount is the sum of what each approval recorded;
 * the rate shown is the latest approval's, or the person's current rate
 * when nothing has been approved with minutes yet.
 */
export async function overtimeMonthSummary(
  session: AppSession,
  month: string,
): Promise<{ rows: SummaryRow[]; totalAmount: number }> {
  const empty = { rows: [], totalAmount: 0 };
  if (!seesWholeCompany(session.membership.roleKey)) return empty;
  const tenantId = session.tenant.id;
  const range = monthRange(month, session.tenant.timezone);
  if (!range) return empty;

  const [requests, policy] = await Promise.all([
    getDb().overtimeRequest.findMany({
      where: { tenantId, fromAt: range },
      select: {
        membershipId: true,
        status: true,
        approvedMinutes: true,
        ratePerHour: true,
        amount: true,
        membership: {
          select: {
            employeeCode: true,
            overtimeRatePerHour: true,
            user: { select: { displayName: true } },
          },
        },
      },
      orderBy: { fromAt: "asc" },
    }),
    loadWorkPolicy(tenantId),
  ]);

  const byPerson = new Map<string, SummaryRow>();
  for (const r of requests) {
    let row = byPerson.get(r.membershipId);
    if (!row) {
      row = {
        membershipId: r.membershipId,
        name: r.membership.user.displayName,
        employeeCode: r.membership.employeeCode,
        approvedMinutes: 0,
        ratePerHour: effectiveRate(policy, toNumber(r.membership.overtimeRatePerHour)),
        amount: 0,
        pending: 0,
      };
      byPerson.set(r.membershipId, row);
    }
    if (r.status === "PENDING") row.pending += 1;
    if (r.status === "APPROVED" && r.approvedMinutes != null) {
      row.approvedMinutes += r.approvedMinutes;
      row.amount += toNumber(r.amount) ?? 0;
      const rate = toNumber(r.ratePerHour);
      if (rate != null) row.ratePerHour = rate; // in time order, so the latest stays
    }
  }

  const rows = [...byPerson.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { rows, totalAmount: rows.reduce((sum, r) => sum + r.amount, 0) };
}
