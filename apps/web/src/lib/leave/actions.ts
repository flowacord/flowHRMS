"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { awardForLeaveApproval } from "@/lib/performance/award";
import { clearActionRequest, raiseLeaveRequest, SUBJECT } from "@/lib/actions/raise";
import { checkAccess } from "@/lib/authz/guard";
import { leaveDecisionSchema, leaveRequestSchema } from "@flowhrms/validation";
import {
  ALREADY_DECIDED,
  DECIDABLE_STATUSES,
  QUESTION_NEEDED,
  isDecidable,
  selfDecisionRefusal,
} from "@/lib/authz/approvals";
import { decisionScopeRefusal } from "@/lib/authz/scope";
import { loadRecordScope } from "@/lib/authz/record-scope";
import {
  formatDateRange,
  leaveDays,
  overlaps,
  payrollMonthLabel,
} from "./policy";

/**
 * Leave server actions.
 *
 * Enforced here (Constitution §3, user-flows.md §4, edge-cases.md):
 * - Overlapping requests are blocked at submission, with the dates named.
 * - Reject ALWAYS requires a reason; the employee sees it verbatim.
 * - Approval records paid/unpaid explicitly — no silent default.
 * - Every decision writes an audit event with before/after values.
 * - Nobody decides their own leave except an Owner; the first final
 *   decision wins; asking for details keeps the request decidable
 *   (lib/authz/approvals.ts).
 */

export type ActionResult =
  | { ok: true; message: string; detail?: string }
  | { ok: false; error: string };

// The request and decision rules live in @flowhrms/validation (leave.ts),
// shared with the app's PATCH/POST /api/v1/leave.

export async function requestLeaveAction(
  input: z.input<typeof leaveRequestSchema>,
): Promise<ActionResult> {
  const parsed = leaveRequestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Check the dates and reason.",
    };
  }

  const { session, decision } = await checkAccess({ module: "LEAVE" });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  const db = getDb();
  const start = new Date(`${parsed.data.startDate}T00:00:00.000Z`);
  const end = new Date(`${parsed.data.endDate}T00:00:00.000Z`);

  // A request queued offline may be retried. Returning the existing one
  // makes a duplicate impossible rather than merely unlikely.
  if (parsed.data.clientRequestId) {
    const already = await db.leaveRequest.findUnique({
      where: {
        tenantId_clientRequestId: {
          tenantId: session.tenant.id,
          clientRequestId: parsed.data.clientRequestId,
        },
      },
    });
    if (already) {
      return {
        ok: true,
        message: "Leave request sent.",
        detail: "This was already sent to your manager.",
      };
    }
  }

  // Overlap guard — name the clashing dates rather than failing vaguely.
  // A request waiting on details can still be approved, so it counts.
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
    return {
      ok: false,
      error: `You already have leave for ${formatDateRange(clash.startDate, clash.endDate, session.tenant.timezone)}. Cancel it first or choose other dates.`,
    };
  }

  const days = leaveDays({ type: parsed.data.type, start, end });

  const request = await db.leaveRequest.create({
    data: {
      tenantId: session.tenant.id,
      membershipId: session.membership.id,
      type: parsed.data.type,
      startDate: start,
      endDate: end,
      halfDayPart:
        parsed.data.type === "HALF_DAY" ? parsed.data.halfDayPart : null,
      reason: parsed.data.reason,
      unpaidDays: days,
      clientRequestId: parsed.data.clientRequestId,
      clientCapturedAt: parsed.data.clientCapturedAt
        ? new Date(parsed.data.clientCapturedAt)
        : null,
    },
  });

  await recordAuditEvent(session, {
    action: "leave.requested",
    entityType: "leave_request",
    entityId: request.id,
    reason: parsed.data.reason,
    after: {
      type: parsed.data.type,
      startDate: parsed.data.startDate,
      endDate: parsed.data.endDate,
      unpaidDays: days,
    },
  });

  const dates = formatDateRange(start, end, session.tenant.timezone);
  await notify.leaveRequested(session, request.id, dates);
  await raiseLeaveRequest(
    session,
    request.id,
    session.membership.id,
    session.user.displayName,
    dates,
  );

  revalidatePath("/leave");
  revalidatePath("/admin/leave");

  return {
    ok: true,
    message: "Leave request sent.",
    detail: "Your manager is notified straight away.",
  };
}

export async function decideLeaveAction(
  input: z.input<typeof leaveDecisionSchema>,
): Promise<ActionResult> {
  const parsed = leaveDecisionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "That decision could not be read. Try again." };
  }

  const { session, decision: access } = await checkAccess({
    module: "LEAVE",
    permission: "leave.approve",
  });
  if (!access.allowed) {
    return { ok: false, error: access.message ?? "You don't have access to this." };
  }

  const reason = parsed.data.reason?.trim();
  if (parsed.data.decision === "REJECTED" && !reason) {
    return { ok: false, error: "Rejecting needs a reason." };
  }
  if (parsed.data.decision === "DETAILS_REQUESTED" && !reason) {
    return { ok: false, error: QUESTION_NEEDED };
  }

  const db = getDb();
  const request = await db.leaveRequest.findFirst({
    where: { id: parsed.data.requestId, tenantId: session.tenant.id },
    include: { membership: { include: { user: true } } },
  });
  if (!request) {
    return { ok: false, error: "That request is no longer available." };
  }
  const own = selfDecisionRefusal({
    actor: { membershipId: session.membership.id, roleKey: session.membership.roleKey },
    subjectMembershipId: request.membershipId,
    kind: "leave",
  });
  if (own) return { ok: false, error: own };
  // A Manager decides only for their own team (lib/authz/scope.ts).
  const outside = decisionScopeRefusal(
    await loadRecordScope(session),
    session.membership.id,
    request.membershipId,
  );
  if (outside) return { ok: false, error: outside };
  if (!isDecidable(request.status)) {
    return { ok: false, error: ALREADY_DECIDED };
  }

  const paid = parsed.data.decision === "APPROVED" ? Boolean(parsed.data.paid) : null;
  const before = { status: request.status, unpaidDays: request.unpaidDays };

  // Conditional on the request still being open: of two approvers pressing
  // at once, exactly one write lands. The other is told, and nothing else
  // (audit, points, notification) happens for it.
  const written = await db.leaveRequest.updateMany({
    where: {
      id: request.id,
      tenantId: session.tenant.id,
      status: { in: [...DECIDABLE_STATUSES] },
    },
    data: {
      status: parsed.data.decision,
      paid,
      unpaidDays: paid ? 0 : request.unpaidDays,
      decidedById: session.membership.id,
      decidedAt: new Date(),
      // Explicitly cleared on approval without a note, so an earlier
      // question is not later shown as the reason for the decision.
      decisionReason: reason ?? null,
    },
  });
  if (written.count === 0) {
    return { ok: false, error: ALREADY_DECIDED };
  }

  await recordAuditEvent(session, {
    action: `leave.${parsed.data.decision.toLowerCase()}`,
    entityType: "leave_request",
    entityId: request.id,
    reason,
    before,
    after: {
      status: parsed.data.decision,
      paid,
      unpaidDays: paid ? 0 : request.unpaidDays,
    },
  });

  await clearActionRequest(
    session,
    SUBJECT.leave,
    request.id,
    parsed.data.decision,
  );

  if (parsed.data.decision === "APPROVED") {
    // Amendment 2, rule 18: leave planned well ahead earns points. Judged
    // from when the request was CREATED, which nobody can backdate.
    await awardForLeaveApproval({
      session,
      membershipId: request.membershipId,
      leaveRequestId: request.id,
      requestedAt: request.createdAt,
      startDate: request.startDate,
    });
  }

  // A question is sent too: the employee is the only one who can answer it.
  await notify.leaveDecision(
    session,
    request.membership.userId,
    parsed.data.decision,
    formatDateRange(request.startDate, request.endDate, session.tenant.timezone),
    reason,
  );

  revalidatePath("/admin/leave");
  revalidatePath("/leave");

  const name = request.membership.user.displayName;
  const month = payrollMonthLabel(request.startDate, session.tenant.timezone);
  if (parsed.data.decision === "APPROVED") {
    return {
      ok: true,
      message: paid
        ? `Approved as paid. No deduction for ${name}.`
        : `Approved. ${request.unpaidDays} unpaid days applied to ${month} payroll for ${name}.`,
    };
  }
  if (parsed.data.decision === "REJECTED") {
    return { ok: true, message: `Rejected. ${name} has been told why.` };
  }
  return { ok: true, message: `Details requested from ${name}.` };
}

const cancelSchema = z.object({ requestId: z.string().uuid() });

export async function cancelLeaveAction(
  input: z.input<typeof cancelSchema>,
): Promise<ActionResult> {
  const parsed = cancelSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That request could not be read." };

  const { session, decision } = await checkAccess({ module: "LEAVE" });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  const db = getDb();
  const request = await db.leaveRequest.findFirst({
    where: {
      id: parsed.data.requestId,
      tenantId: session.tenant.id,
      membershipId: session.membership.id, // own records only
    },
  });
  if (!request) return { ok: false, error: "That request is no longer available." };
  if (request.status === "CANCELLED") {
    return { ok: true, message: "This request is already cancelled." };
  }

  await db.leaveRequest.update({
    where: { id: request.id },
    data: { status: "CANCELLED", cancelledAt: new Date() },
  });

  await recordAuditEvent(session, {
    action: "leave.cancelled",
    entityType: "leave_request",
    entityId: request.id,
    before: { status: request.status },
    after: { status: "CANCELLED" },
  });

  revalidatePath("/leave");
  revalidatePath("/admin/leave");

  return { ok: true, message: "Leave request cancelled." };
}
