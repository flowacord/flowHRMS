import "server-only";

import { getDb } from "@/lib/db";
import { devFixtureOffline } from "@/lib/auth/fixture";
import type { AppSession } from "@/lib/auth/types";
import { approversInScope } from "@/lib/authz/record-scope";
import { proofReviewHref } from "@/lib/tasks/links";
import { queuePushes, sendSoon, type PushOptions } from "@/lib/push/outbox";
import type { Prisma } from "@/generated/prisma/client";
import { maskMobile } from "@flowhrms/validation";
import { formatClockTime, formatDuration } from "@/lib/attendance/policy";
import { overtimeStartedTitle } from "@/lib/overtime/policy";

/**
 * In-app notifications (MODULES.md: Notifications is a CORE module).
 *
 * Every notice below is written here and nowhere else: in-app, always, and
 * a push to each of the person's phones in the same transaction
 * (lib/push, PUSH-NOTIFICATIONS.md). Push follows the company's switch, its
 * tick for the event in the settings matrix (when the notice has a row
 * there), and its quiet hours. Email, WhatsApp and SMS have no provider;
 * their catalog flags are `built: false`, and settings show them as "Not
 * available yet" rather than as switches (./channels.ts). Account emails
 * (invitations, receipts) are separate: lib/email.
 *
 * Titles are ≤60 characters and never guilt-framed: state the fact and the
 * next action (voice-and-microcopy.md §10).
 */

interface NotificationInput {
  tenantId: string;
  userId: string;
  title: string;
  body?: string;
  href?: string;
}

async function create(input: NotificationInput, push: PushOptions = {}): Promise<void> {
  if (devFixtureOffline()) return; // dev preview session has no database
  const dueNow = await getDb().$transaction(async (tx) => {
    const notification = await tx.notification.create({ data: input });
    return queuePushes(tx, notification, push);
  });
  if (dueNow > 0) sendSoon();
}

/**
 * Active holders of `permission` who may decide about the session's own
 * request: company-wide roles, and managers only when it is someone in
 * their team (lib/authz/scope.ts) — the same people the tile reaches.
 */
async function approversOfOwnRequest(
  session: AppSession,
  permission: "attendance.review" | "leave.approve",
): Promise<Array<{ userId: string }>> {
  const holders = await getDb().tenantMembership.findMany({
    where: {
      tenantId: session.tenant.id,
      status: "ACTIVE",
      role: { permissions: { some: { permission: { key: permission } } } },
    },
    select: { id: true, userId: true, role: { select: { key: true } } },
  });
  return approversInScope(
    session.tenant.id,
    session.membership.id,
    holders.map((h) => ({ membershipId: h.id, roleKey: h.role.key, userId: h.userId })),
  );
}

/** Notify reviewers that an attendance exception needs a decision. */
async function attendanceException(
  session: AppSession,
  recordId: string,
): Promise<void> {
  if (devFixtureOffline()) return;

  // Everyone in the tenant whose role can review attendance.
  const reviewers = await approversOfOwnRequest(session, "attendance.review");

  await Promise.all(
    reviewers
      .filter((r) => r.userId !== session.user.id)
      .map((r) =>
        create({
          tenantId: session.tenant.id,
          userId: r.userId,
          title: "Attendance needs your review",
          body: `${session.user.displayName} checked in outside the permitted area.`,
          href: `/admin/attendance?record=${recordId}`,
        }, { event: "attendance_exception" }),
      ),
  );
}

/** Tell the employee what their manager decided. */
async function attendanceDecision(
  session: AppSession,
  userId: string,
  decision: "APPROVED" | "REJECTED" | "DETAILS_REQUESTED",
  reason?: string,
): Promise<void> {
  const title =
    decision === "APPROVED"
      ? "Attendance approved"
      : decision === "REJECTED"
        ? "Attendance needs a correction"
        : "Your manager asked for details";
  await create({
    tenantId: session.tenant.id,
    userId,
    title,
    body: reason,
    href: "/attendance",
  });
}

/** Leave decision — or the approver's question — for the requester. */
async function leaveDecision(
  session: AppSession,
  userId: string,
  decision: "APPROVED" | "REJECTED" | "DETAILS_REQUESTED",
  dates: string,
  reason?: string,
): Promise<void> {
  await create({
    tenantId: session.tenant.id,
    userId,
    title:
      decision === "DETAILS_REQUESTED"
        ? `Question about your leave: ${dates}`
        : `Leave ${decision === "APPROVED" ? "approved" : "rejected"}: ${dates}`,
    body: reason,
    href: "/leave",
  }, { event: "leave_decision" });
}

/** A new leave request for approvers. */
async function leaveRequested(
  session: AppSession,
  requestId: string,
  dates: string,
): Promise<void> {
  if (devFixtureOffline()) return;
  const approvers = await approversOfOwnRequest(session, "leave.approve");
  await Promise.all(
    approvers
      .filter((a) => a.userId !== session.user.id)
      .map((a) =>
        create({
          tenantId: session.tenant.id,
          userId: a.userId,
          title: `Leave request: ${dates}`,
          body: `From ${session.user.displayName}.`,
          href: `/admin/leave?request=${requestId}`,
        }, { event: "leave_request" }),
      ),
  );
}

/** A task was assigned to someone. */
async function taskAssigned(
  session: AppSession,
  userId: string,
  taskTitle: string,
  taskId: string,
): Promise<void> {
  await create({
    tenantId: session.tenant.id,
    userId,
    title: `New task from ${session.user.displayName.split(/\s+/)[0]}`,
    body: taskTitle,
    href: `/tasks/${taskId}`,
  }, { event: "task_assigned" });
}

/** Proof submitted — for the task creator. */
async function proofSubmitted(
  session: AppSession,
  userId: string,
  taskTitle: string,
  taskId: string,
): Promise<void> {
  await create({
    tenantId: session.tenant.id,
    userId,
    title: "Proof submitted for review",
    body: taskTitle,
    href: proofReviewHref(taskId),
  }, { event: "proof_submitted" });
}

/** Proof decision — for the assignee. */
async function proofDecision(
  session: AppSession,
  userId: string,
  taskTitle: string,
  taskId: string,
  decision: "APPROVED" | "REJECTED" | "DETAILS_REQUESTED",
  reason?: string,
): Promise<void> {
  const title =
    decision === "APPROVED"
      ? `Proof approved: ${taskTitle}`
      : decision === "REJECTED"
        ? `Proof needs redoing: ${taskTitle}`
        : `Details requested: ${taskTitle}`;
  await create({
    tenantId: session.tenant.id,
    userId,
    title: title.slice(0, 60),
    body: reason,
    href: `/tasks/${taskId}`,
  }, { event: "proof_decision" });
}

/**
 * A performance moment — badge, level, streak milestone. A bell notice,
 * NEVER an action tile: nothing here needs a decision
 * (PERFORMANCE-MODULE.md §B).
 */
async function performanceMoment(
  session: AppSession,
  userId: string,
  title: string,
  body?: string,
): Promise<void> {
  await create({
    tenantId: session.tenant.id,
    userId,
    title: title.slice(0, 60),
    body,
    href: "/performance",
  });
}

/**
 * An expense claim moved — approved, partly approved, rejected, settled.
 * The reason travels verbatim (EXPENSES-MODULE.md §11).
 */
async function expenseUpdate(
  session: AppSession,
  userId: string,
  title: string,
  body: string | undefined,
  href: string,
): Promise<void> {
  await create({
    tenantId: session.tenant.id,
    userId,
    title: title.slice(0, 60),
    body,
    href,
  });
}

/**
 * A field visit tap, or a trip decision (FIELD-VISITS-MODULE.md §4). A bell
 * notice only: the one decision in field visits — approving a trip — is
 * an action tile, raised separately.
 */
async function fieldVisit(
  tenantId: string,
  userIds: readonly string[],
  title: string,
  body: string | undefined,
  href: string,
): Promise<void> {
  await Promise.all(
    [...new Set(userIds)].map((userId) =>
      create({ tenantId, userId, title: title.slice(0, 60), body, href }),
    ),
  );
}

/**
 * The person's own password was changed. Sent to them, not to admins: if it
 * was them, it is confirmation; if it wasn't, it is the alarm.
 */
async function passwordChanged(session: AppSession, at: Date): Promise<void> {
  const when = new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: session.tenant.timezone,
  }).format(at);
  await create({
    tenantId: session.tenant.id,
    userId: session.user.id,
    title: "Your password was changed",
    body: `Changed ${when}. If this wasn't you, change it again now and tell your admin.`,
    href: "/account",
  }, { urgent: true });
}

/**
 * Someone started overtime — for the people who may approve it (named by
 * lib/overtime/service.ts, never the person themselves). Overtime only:
 * nothing here describes how the minutes are worked out.
 */
async function overtimeStarted(
  tenantId: string,
  /** Each approver, with the link that opens a page they can decide it on (overtimeHref). */
  recipients: ReadonlyArray<{ userId: string; href: string }>,
  name: string,
  at: Date,
  timezone: string,
): Promise<void> {
  const title = overtimeStartedTitle(name, formatClockTime(at, timezone));
  const byUser = new Map(recipients.map((r) => [r.userId, r.href]));
  await Promise.all(
    [...byUser].map(([userId, href]) =>
      create(
        {
          tenantId,
          userId,
          title,
          body: "Approve or reject it on the Overtime page.",
          href,
        },
        { event: "overtime_requested" },
      ),
    ),
  );
}

/** The decision on someone's overtime, for them. */
async function overtimeDecision(
  session: AppSession,
  userId: string,
  decision: "APPROVED" | "REJECTED",
  /** Approved minutes; null while the overtime is still running. */
  minutes: number | null,
  dateLabel: string,
  reason?: string,
): Promise<void> {
  const title =
    decision === "REJECTED"
      ? "Your overtime was not approved"
      : minutes == null
        ? "Your overtime was approved"
        : `Your overtime was approved (${formatDuration(minutes)})`;
  const body =
    decision === "REJECTED"
      ? `${dateLabel}: ${reason ?? ""}`.trim()
      : minutes == null
        ? `${dateLabel}. Your minutes are counted when the overtime ends.`
        : `${dateLabel}.`;
  await create(
    { tenantId: session.tenant.id, userId, title: title.slice(0, 60), body, href: "/attendance" },
    { event: "overtime_decided" },
  );
}

/** Still at work after the automatic check-out: overtime can be started. */
async function overtimeReminder(tenantId: string, userId: string): Promise<void> {
  await create(
    {
      tenantId,
      userId,
      title: "Still at work? Start overtime",
      body: "Check in again to start your overtime.",
      href: "/attendance",
    },
    { event: "overtime_reminder" },
  );
}

/**
 * The person's mobile number was changed by an approved request
 * (lib/users/mobile-change/service.ts). Sent to them in every company it
 * was approved in, inside the transaction that changed it, so the notice
 * and the change stand or fall together. Like a password change it is the
 * alarm if it wasn't them, so it goes through quiet hours. The new number
 * is shown masked, never in full.
 */
async function mobileChanged(
  tx: Prisma.TransactionClient,
  tenantIds: readonly string[],
  userId: string,
  newPhone: string,
): Promise<void> {
  if (devFixtureOffline()) return;
  let dueNow = 0;
  for (const tenantId of new Set(tenantIds)) {
    const notification = await tx.notification.create({
      data: {
        tenantId,
        userId,
        title: `Your mobile number was changed to ${maskMobile(newPhone)}`,
        body: "If this wasn't you, tell your admin now.",
        href: "/account",
      },
    });
    dueNow += await queuePushes(tx, notification, { urgent: true });
  }
  if (dueNow > 0) sendSoon();
}

export const notify = {
  mobileChanged,
  passwordChanged,
  fieldVisit,
  attendanceException,
  attendanceDecision,
  leaveDecision,
  leaveRequested,
  taskAssigned,
  proofSubmitted,
  proofDecision,
  performanceMoment,
  expenseUpdate,
  overtimeStarted,
  overtimeDecision,
  overtimeReminder,
};

/** Unread count for the top-bar bell. */
export async function unreadNotificationCount(
  tenantId: string,
  userId: string,
): Promise<number> {
  if (devFixtureOffline()) return 0;
  return getDb().notification.count({
    where: { tenantId, userId, readAt: null },
  });
}
