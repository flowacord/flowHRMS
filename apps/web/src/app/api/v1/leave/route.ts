import { NextRequest, NextResponse } from "next/server";
import type { LeaveStatus } from "@/generated/prisma/client";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";
import { recordAuditEvent } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { awardForLeaveApproval } from "@/lib/performance/award";
import { clearActionRequest, raiseLeaveRequest, SUBJECT } from "@/lib/actions/raise";
import {
  ALREADY_DECIDED,
  DECIDABLE_STATUSES,
  QUESTION_NEEDED,
  isDecidable,
  selfDecisionRefusal,
} from "@/lib/authz/approvals";
import { decidableWhere, decisionScopeRefusal } from "@/lib/authz/scope";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { formatDateRange, overlaps, payrollMonthLabel } from "@/lib/leave/policy";

export const dynamic = "force-dynamic";

/** One team leave request as the mobile approval queue shows it. */
interface TeamLeaveRequestRow {
  id: string;
  employeeName: string;
  employeeCode: string;
  branch: string;
  category: string;
  type: string;
  startDate: string;
  endDate: string;
  dateRange: string;
  days: number;
  reason: string;
  status: LeaveStatus;
  appliedOn: string;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DECISIONS = ["APPROVED", "REJECTED", "DETAILS_REQUESTED"] as const;
type Decision = (typeof DECISIONS)[number];

type LeaveTypeEnum = "FULL_DAY" | "HALF_DAY" | "EMERGENCY";

function normalizeLeaveType(type?: string): LeaveTypeEnum {
  if (!type) return "FULL_DAY";
  const upper = type.toUpperCase();
  if (upper.includes("HALF")) return "HALF_DAY";
  if (upper.includes("EMERGENCY")) return "EMERGENCY";
  return "FULL_DAY";
}

function calculateDays(start: string, end: string, isHalfDay?: boolean): number {
  if (isHalfDay) return 0.5;
  try {
    const s = new Date(start).getTime();
    const e = new Date(end).getTime();
    const diff = Math.max(1, Math.round((e - s) / (1000 * 60 * 60 * 24)) + 1);
    return isNaN(diff) ? 1 : diff;
  } catch {
    return 1;
  }
}

function inferLeaveCategory(r: { type: string; reason?: string | null }): string {
  const reason = (r.reason || "").toLowerCase();
  if (
    r.type === "EMERGENCY" ||
    reason.startsWith("[sick") ||
    /sick|doctor|medical|hospital|fever|health|illness|clinic|surgery|treatment|injury/i.test(reason)
  ) {
    return "Sick Leave";
  }
  if (
    r.type === "HALF_DAY" ||
    reason.startsWith("[casual") ||
    /casual|personal|urgent|family|function|bank|errand|event|wedding|ceremony/i.test(reason)
  ) {
    return "Casual Leave";
  }
  return "Paid Leave";
}

function computeDynamicBalances(approvedRequests: Array<{
  type: string;
  startDate: Date | string;
  endDate: Date | string;
  unpaidDays?: number | null;
  reason?: string | null;
}>) {
  let usedSL = 0;
  let usedCL = 0;
  let usedPL = 0;

  for (const r of approvedRequests) {
    const startStr = r.startDate instanceof Date ? r.startDate.toISOString().split("T")[0] : String(r.startDate).split("T")[0];
    const endStr = r.endDate instanceof Date ? r.endDate.toISOString().split("T")[0] : String(r.endDate).split("T")[0];
    const days = (r.unpaidDays && r.unpaidDays > 0)
      ? Number(r.unpaidDays)
      : (r.type === "HALF_DAY" ? 0.5 : calculateDays(startStr, endStr));

    const category = inferLeaveCategory(r);
    if (category === "Sick Leave") {
      usedSL += days;
    } else if (category === "Casual Leave") {
      usedCL += days;
    } else {
      usedPL += days;
    }
  }

  // Sick Leave total: 8
  const actualUsedSL = Math.min(8, usedSL);
  const slOverflow = Math.max(0, usedSL - 8);

  // Casual Leave total: 12
  const actualUsedCL = Math.min(12, usedCL);
  const clOverflow = Math.max(0, usedCL - 12);

  // Paid Leave total: 18 (absorbs overflow if employee exceeded quota)
  const totalPL = usedPL + slOverflow + clOverflow;
  const actualUsedPL = Math.min(18, totalPL);

  return [
    {
      type: "Paid Leave",
      key: "PL",
      total: 18,
      used: actualUsedPL,
      available: Math.max(0, 18 - actualUsedPL),
    },
    {
      type: "Casual Leave",
      key: "CL",
      total: 12,
      used: actualUsedCL,
      available: Math.max(0, 12 - actualUsedCL),
    },
    {
      type: "Sick Leave",
      key: "SL",
      total: 8,
      used: actualUsedSL,
      available: Math.max(0, 8 - actualUsedSL),
    },
  ];
}

/**
 * GET /api/v1/leave
 * Returns live leave requests and computed balances directly from PostgreSQL.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "LEAVE" });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const membership = auth.membership;
    const session = auth.session;
    // The web's leave queue (admin/leave/page.tsx) needs leave.view.
    const canViewTeam = session.permissions.has("leave.view");

    // Query real leave requests from PostgreSQL for this employee
    const userRequests = await db.leaveRequest.findMany({
      where: {
        membershipId: membership.id,
        tenantId: membership.tenantId,
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    // Calculate dynamic live balances from APPROVED requests in database
    const approvedRequests = userRequests.filter((r) => r.status === "APPROVED");
    const dynamicBalances = computeDynamicBalances(approvedRequests);

    const formattedRequests = userRequests.map((r) => {
      const startStr = r.startDate instanceof Date ? r.startDate.toISOString().split("T")[0] : String(r.startDate).split("T")[0];
      const endStr = r.endDate instanceof Date ? r.endDate.toISOString().split("T")[0] : String(r.endDate).split("T")[0];
      const appliedStr = r.createdAt instanceof Date ? r.createdAt.toISOString().split("T")[0] : String(r.createdAt).split("T")[0];
      const category = inferLeaveCategory(r);

      const durationDays = (r.unpaidDays && r.unpaidDays > 0)
        ? r.unpaidDays
        : (r.type === "HALF_DAY" ? 0.5 : calculateDays(startStr, endStr));

      return {
        id: r.id,
        category,
        type: r.type === "FULL_DAY" ? "Full Day" : r.type === "HALF_DAY" ? "Half Day" : "Emergency",
        startDate: startStr,
        endDate: endStr,
        dateRange: `${startStr} – ${endStr}`,
        days: durationDays,
        reason: r.reason || "No reason provided",
        status: r.status,
        note: r.decisionReason || (r.status === "PENDING" ? "Sent · Waiting for manager approval" : r.status === "APPROVED" ? "Approved by Manager" : "Reviewed"),
        appliedOn: appliedStr,
      };
    });

    // Team requests: only people in the caller's team (company-wide roles:
    // everyone), and their own left out unless they are the Owner — the
    // same line the web's queue draws (lib/authz/scope.ts decidableWhere).
    let formattedTeamRequests: TeamLeaveRequestRow[] = [];
    if (canViewTeam) {
      const rawTeamRequests = await db.leaveRequest.findMany({
        where: {
          tenantId: session.tenant.id,
          ...decidableWhere(
            { membershipId: session.membership.id, roleKey: session.membership.roleKey },
            await loadRecordScope(session),
          ),
        },
        include: {
          membership: {
            include: {
              user: true,
              branch: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 30,
      });

      formattedTeamRequests = rawTeamRequests.map((r) => {
        const startStr = r.startDate instanceof Date ? r.startDate.toISOString().split("T")[0] : String(r.startDate).split("T")[0];
        const endStr = r.endDate instanceof Date ? r.endDate.toISOString().split("T")[0] : String(r.endDate).split("T")[0];
        const appliedStr = r.createdAt instanceof Date ? r.createdAt.toISOString().split("T")[0] : String(r.createdAt).split("T")[0];
        const category = inferLeaveCategory(r);

        const durationDays = (r.unpaidDays && r.unpaidDays > 0)
          ? r.unpaidDays
          : (r.type === "HALF_DAY" ? 0.5 : calculateDays(startStr, endStr));

        return {
          id: r.id,
          employeeName: r.membership?.user?.displayName || "Employee",
          employeeCode: r.membership?.employeeCode || "N/A",
          branch: r.membership?.branch?.name || "Main Branch",
          category,
          type: r.type === "FULL_DAY" ? "Full Day" : r.type === "HALF_DAY" ? "Half Day" : "Emergency",
          startDate: startStr,
          endDate: endStr,
          dateRange: `${startStr} – ${endStr}`,
          days: durationDays,
          reason: r.reason || "Applied via Mobile",
          status: r.status,
          appliedOn: appliedStr,
        };
      });
    }

    return NextResponse.json(
      {
        ok: true,
        data: {
          balances: dynamicBalances,
          requests: formattedRequests,
          teamRequests: formattedTeamRequests,
        },
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (err: unknown) {
    console.error("[API_V1_LEAVE_GET]", err);
    return NextResponse.json(
      { ok: false, error: "Leave could not be loaded. Try again." },
      { status: 500 }
    );
  }
}

/**
 * POST /api/v1/leave
 * Files a leave request for the caller, with the web's rules
 * (lib/leave/actions.ts requestLeaveAction): dates checked, overlaps
 * refused with the dates named, audited, approvers told.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "LEAVE" });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const session = auth.session;
    const body = await req.json().catch(() => ({}));
    const { leaveType, leaveCategory, startDate, endDate, reason, isHalfDay } = body;

    if (!startDate || !endDate) {
      return NextResponse.json(
        { ok: false, error: "Start date and end date are required." },
        { status: 400 }
      );
    }
    if (!DATE_ONLY.test(String(startDate)) || !DATE_ONLY.test(String(endDate))) {
      return NextResponse.json(
        { ok: false, error: "Use a date like 2026-08-12." },
        { status: 400 }
      );
    }
    if (endDate < startDate) {
      return NextResponse.json(
        { ok: false, error: "The end date cannot be before the start date." },
        { status: 400 }
      );
    }
    if (typeof reason === "string" && reason.trim().length > 500) {
      return NextResponse.json(
        { ok: false, error: "Keep the reason under 500 characters." },
        { status: 400 }
      );
    }

    const start = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T00:00:00.000Z`);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      return NextResponse.json(
        { ok: false, error: "Use a date like 2026-08-12." },
        { status: 400 }
      );
    }

    // Normalize type and category
    let normalizedType: LeaveTypeEnum = normalizeLeaveType(leaveType);
    if (leaveCategory === "Sick Leave" || leaveType === "EMERGENCY") {
      normalizedType = "EMERGENCY";
    } else if (isHalfDay || leaveType === "HALF_DAY") {
      normalizedType = "HALF_DAY";
    }

    // Overlap guard — a request waiting on details can still be approved,
    // so it counts too.
    const existing = await db.leaveRequest.findMany({
      where: {
        tenantId: session.tenant.id,
        membershipId: session.membership.id,
        status: { in: [...DECIDABLE_STATUSES, "APPROVED"] },
      },
      select: { startDate: true, endDate: true },
    });
    const clash = existing.find((e) =>
      overlaps({ start, end }, { start: e.startDate, end: e.endDate }),
    );
    if (clash) {
      return NextResponse.json(
        {
          ok: false,
          error: `You already have leave for ${formatDateRange(clash.startDate, clash.endDate, session.tenant.timezone)}. Cancel it first or choose other dates.`,
        },
        { status: 409 }
      );
    }

    const daysCount = calculateDays(startDate, endDate, Boolean(isHalfDay || normalizedType === "HALF_DAY"));

    let finalReason = (typeof reason === "string" ? reason : "").trim() || "Applied via FlowHRMS Mobile";
    if (leaveCategory && !finalReason.startsWith(`[${leaveCategory}]`)) {
      finalReason = `[${leaveCategory}] ${finalReason}`;
    }

    const created = await db.leaveRequest.create({
      data: {
        tenantId: session.tenant.id,
        membershipId: session.membership.id,
        type: normalizedType,
        startDate: start,
        endDate: end,
        reason: finalReason,
        status: "PENDING",
        unpaidDays: daysCount,
        clientCapturedAt: new Date(),
      },
    });

    await recordAuditEvent(session, {
      action: "leave.requested",
      entityType: "leave_request",
      entityId: created.id,
      reason: finalReason,
      after: { type: normalizedType, startDate, endDate, unpaidDays: daysCount },
    });

    const dates = formatDateRange(start, end, session.tenant.timezone);
    await notify.leaveRequested(session, created.id, dates);
    await raiseLeaveRequest(
      session,
      created.id,
      session.membership.id,
      session.user.displayName,
      dates,
    );

    const appliedStr = created.createdAt.toISOString().split("T")[0];
    const category = inferLeaveCategory({ type: normalizedType, reason: finalReason });

    return NextResponse.json({
      ok: true,
      message: `Leave request for ${category} (${startDate} to ${endDate}) saved to database.`,
      request: {
        id: created.id,
        category,
        type: normalizedType === "FULL_DAY" ? "Full Day" : normalizedType === "HALF_DAY" ? "Half Day" : "Emergency",
        startDate,
        endDate,
        dateRange: `${startDate} – ${endDate}`,
        days: daysCount,
        reason: created.reason,
        status: created.status,
        note: "Sent · Waiting for manager approval",
        appliedOn: appliedStr,
      },
    });
  } catch (err: unknown) {
    console.error("[API_V1_LEAVE_POST]", err);
    return NextResponse.json(
      { ok: false, error: "The leave request could not be saved. Try again." },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/v1/leave
 * Approve, reject or ask about a leave request — exactly the web's
 * decideLeaveAction (lib/leave/actions.ts): leave.approve, nobody decides
 * their own (Owner excepted), team scope, only open requests, first
 * decision wins.
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, {
      module: "LEAVE",
      requiredPermission: "leave.approve",
    });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const session = auth.session;
    const body = await req.json().catch(() => ({}));
    const requestId = body.requestId || body.id;
    const decision = String(body.decision || body.status || "").toUpperCase() as Decision;

    if (!isUuid(requestId) || !(DECISIONS as readonly string[]).includes(decision)) {
      return NextResponse.json(
        { ok: false, error: "requestId (or id) and decision (APPROVED | REJECTED | DETAILS_REQUESTED) are required." },
        { status: 400 }
      );
    }

    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) || undefined : undefined;
    if (decision === "REJECTED" && !reason) {
      return NextResponse.json({ ok: false, error: "Rejecting needs a reason." }, { status: 400 });
    }
    if (decision === "DETAILS_REQUESTED" && !reason) {
      return NextResponse.json({ ok: false, error: QUESTION_NEEDED }, { status: 400 });
    }

    const request = await db.leaveRequest.findFirst({
      where: { id: requestId, tenantId: session.tenant.id },
      include: { membership: { include: { user: true } } },
    });
    if (!request) {
      return NextResponse.json(
        { ok: false, error: "That request is no longer available." },
        { status: 404 }
      );
    }

    const own = selfDecisionRefusal({
      actor: { membershipId: session.membership.id, roleKey: session.membership.roleKey },
      subjectMembershipId: request.membershipId,
      kind: "leave",
    });
    if (own) return NextResponse.json({ ok: false, error: own }, { status: 403 });

    const outside = decisionScopeRefusal(
      await loadRecordScope(session),
      session.membership.id,
      request.membershipId,
    );
    if (outside) return NextResponse.json({ ok: false, error: outside }, { status: 403 });

    if (!isDecidable(request.status)) {
      return NextResponse.json({ ok: false, error: ALREADY_DECIDED }, { status: 409 });
    }

    // Paid or unpaid is an explicit choice — no silent default.
    const paid = decision === "APPROVED" ? body.paid === true : null;
    const before = { status: request.status, unpaidDays: request.unpaidDays };

    // Conditional on the request still being open: of two approvers pressing
    // at once, exactly one write lands.
    const written = await db.leaveRequest.updateMany({
      where: {
        id: request.id,
        tenantId: session.tenant.id,
        status: { in: [...DECIDABLE_STATUSES] },
      },
      data: {
        status: decision,
        paid,
        unpaidDays: paid ? 0 : request.unpaidDays,
        decidedById: session.membership.id,
        decidedAt: new Date(),
        decisionReason: reason ?? null,
      },
    });
    if (written.count === 0) {
      return NextResponse.json({ ok: false, error: ALREADY_DECIDED }, { status: 409 });
    }

    await recordAuditEvent(session, {
      action: `leave.${decision.toLowerCase()}`,
      entityType: "leave_request",
      entityId: request.id,
      reason,
      before,
      after: { status: decision, paid, unpaidDays: paid ? 0 : request.unpaidDays },
    });

    await clearActionRequest(session, SUBJECT.leave, request.id, decision);

    if (decision === "APPROVED") {
      await awardForLeaveApproval({
        session,
        membershipId: request.membershipId,
        leaveRequestId: request.id,
        requestedAt: request.createdAt,
        startDate: request.startDate,
      });
    }

    await notify.leaveDecision(
      session,
      request.membership.userId,
      decision,
      formatDateRange(request.startDate, request.endDate, session.tenant.timezone),
      reason,
    );

    const updated = await db.leaveRequest.findFirst({
      where: { id: request.id, tenantId: session.tenant.id },
    });

    const name = request.membership.user.displayName;
    const month = payrollMonthLabel(request.startDate, session.tenant.timezone);
    const message =
      decision === "APPROVED"
        ? paid
          ? `Approved as paid. No deduction for ${name}.`
          : `Approved. ${request.unpaidDays} unpaid days applied to ${month} payroll for ${name}.`
        : decision === "REJECTED"
          ? `Rejected. ${name} has been told why.`
          : `Details requested from ${name}.`;

    return NextResponse.json({ ok: true, message, request: updated });
  } catch (err: unknown) {
    console.error("[API_V1_LEAVE_PATCH]", err);
    return NextResponse.json(
      { ok: false, error: "The decision could not be saved. Try again." },
      { status: 500 }
    );
  }
}
