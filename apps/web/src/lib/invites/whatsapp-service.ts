import "server-only";

import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { inviteRoleRefusal, sessionRankFn } from "@/lib/roles/rank";
import { showMobileButton } from "@/lib/users/mobile-reveal";
import type { AppSession } from "@/lib/auth/types";
import { issueLinkInvite, type InviteFrom } from "./deliver";
import { canResendInvite } from "./policy";
import { whatsappInviteUrl } from "./whatsapp";

/**
 * The WhatsApp invitation, shared by the website's server actions
 * (actions.ts) and the phone app's routes (/api/v1/employees), so both apply
 * the same gate and the same rules.
 *
 * The wa.me address carries the FULL mobile number, so it is only given to
 * someone who may both invite and see that number on the employee screen
 * (the Show button's rule). Audit records name the membership and the
 * invitation, never the number or the link.
 */

/** Who is inviting, for the invitation row and the email. */
export function fromSession(session: AppSession): InviteFrom {
  return {
    tenantId: session.tenant.id,
    companyName: session.tenant.name,
    timeZone: session.tenant.timezone,
    invitedByUserId: session.user.id,
    invitedByName: session.user.displayName,
  };
}

/**
 * The wa.me address for a link just issued, only for a viewer who may see
 * this person's number. It carries the full number, so each one returned is
 * audited. Anyone else gets undefined and still has the link.
 */
export async function gatedWhatsappUrl(
  session: AppSession,
  scope: "all" | ReadonlySet<string>,
  p: {
    membershipId: string;
    userId: string;
    phone: string | null;
    name: string;
    link: string;
    inviteId?: string;
    inReportingLine?: boolean;
  },
): Promise<string | undefined> {
  const may = showMobileButton({
    session,
    targetUserId: p.userId,
    hasPhone: Boolean(p.phone),
    screen: "employee",
    sameCompany: true,
    inReportingLine: p.inReportingLine ?? (scope === "all" || scope.has(p.membershipId)),
  });
  if (!may) return undefined;
  const url = whatsappInviteUrl({
    phone: p.phone,
    employeeName: p.name,
    companyName: session.tenant.name,
    link: p.link,
  });
  if (!url) return undefined;
  await recordAuditEvent(session, {
    action: "employee.invite_whatsapp_sent",
    entityType: "membership",
    entityId: p.membershipId,
    metadata: { membershipId: p.membershipId, ...(p.inviteId ? { inviteId: p.inviteId } : {}) },
  });
  return url;
}

/** `status` is the HTTP status the phone app's route answers with. */
export type SendOnWhatsAppResult =
  | { ok: true; url: string }
  | { ok: false; error: string; status: 403 | 404 | 409 | 429 };

/**
 * "Send invitation on WhatsApp" for someone with no email: a fresh LINK
 * invitation (the old link stops working) and the wa.me address that opens
 * WhatsApp with the message typed out. The caller has already checked the
 * Employees module and employees.manage.
 */
export async function sendInviteOnWhatsApp(
  session: AppSession,
  membershipId: string,
): Promise<SendOnWhatsAppResult> {
  const db = getDb();
  const membership = await db.tenantMembership.findFirst({
    where: { id: membershipId, tenantId: session.tenant.id },
    include: { user: true, role: { select: { key: true } }, invites: { orderBy: { createdAt: "desc" }, take: 1 } },
  });
  if (!membership) return { ok: false, error: "That employee is no longer available.", status: 404 };

  const scope = await loadRecordScope(session);
  const mayReadNumber = showMobileButton({
    session,
    targetUserId: membership.userId,
    hasPhone: Boolean(membership.user.phone),
    screen: "employee",
    sameCompany: true,
    inReportingLine: scope === "all" || scope.has(membership.id),
  });
  if (!mayReadNumber) {
    return { ok: false, error: "You can't send this invitation on WhatsApp.", status: 403 };
  }

  // Whoever opens this link becomes that person, so the same rule as
  // resetting their password applies: not above the actor, nothing the
  // actor lacks.
  const roleRefusal = inviteRoleRefusal(
    await sessionRankFn(session),
    { roleKey: session.membership.roleKey, permissions: session.permissions },
    membership.role.key,
  );
  if (roleRefusal) return { ok: false, error: roleRefusal, status: 403 };

  if (membership.user.email) {
    return {
      ok: false,
      error: "They have an email address, so their invitation goes by email. Use Send again.",
      status: 409,
    };
  }
  if (membership.status !== "INVITED") {
    return { ok: false, error: `${membership.user.displayName} has already joined.`, status: 409 };
  }

  const latest = membership.invites[0];
  if (latest) {
    const gate = canResendInvite(
      { status: latest.status, resendCount: latest.resendCount, lastResendAt: latest.lastResendAt },
      new Date(),
    );
    if (!gate.allowed) return { ok: false, error: gate.reason, status: 429 };
  }

  const message = {
    phone: membership.user.phone,
    employeeName: membership.user.displayName,
    companyName: session.tenant.name,
  };
  // Check the number is one WhatsApp can use before a link is made for it.
  if (!whatsappInviteUrl({ ...message, link: "https://invalid.example/" })) {
    return { ok: false, error: "There's no valid mobile number on file for them.", status: 409 };
  }

  const issued = await issueLinkInvite(fromSession(session), {
    membershipId: membership.id,
    isResend: Boolean(latest),
  });
  const url = whatsappInviteUrl({ ...message, link: issued.link })!;

  await recordAuditEvent(session, {
    action: "employee.invite_whatsapp_sent",
    entityType: "membership",
    entityId: membership.id,
    metadata: { membershipId: membership.id, inviteId: issued.inviteId },
  });
  return { ok: true, url };
}
