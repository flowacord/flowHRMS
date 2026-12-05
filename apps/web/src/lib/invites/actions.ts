"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { checkAccess } from "@/lib/authz/guard";
import { getSupabaseAdmin, ADMIN_KEY_MISSING } from "@/lib/supabase/admin";
import { GIVE_REFUSAL, lacksRolePermissions, sessionRankFn } from "@/lib/roles/rank";
import { inviteEmployeeSchema, type InviteEmployeeInput } from "@flowhrms/validation";
import { mediaExists } from "@/lib/media/urls";
import { mediaPathOk } from "@/lib/media/bucket";
import { deliverInvite, issueLinkInvite, type InviteDelivery, type InviteFrom } from "./deliver";
import { BULK_RESEND_LIMIT, expiredInvites } from "./expired";
import { whatsappInviteUrl } from "./whatsapp";
import { hiddenSignInAddress } from "@/lib/auth/sign-in-identifier";
import { showMobileButton } from "@/lib/users/mobile-reveal";
import { visibleIds } from "@/lib/authz/scope";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { statusChangeRefusal } from "@/lib/employees/guard";
import { applyLeaving, endSessions, otherActiveOwners } from "@/lib/employees/leaving";
import {
  INVITE_HELD_REASON,
  invitationsHeld,
  canResendInvite,
  describeClash,
  normaliseEmployeeCode,
} from "./policy";

/**
 * Employee invitation and onboarding.
 *
 * The chain, and where each link is enforced:
 *
 *   admin invites   → permission + module checked server-side (checkAccess)
 *   identity        → duplicates rejected without leaking other tenants
 *   auth account    → created with the SECRET key, server-only
 *   invitation      → random token; only its hash is stored
 *   email           → sent by us; failure surfaces the link instead
 *   employee opens  → token proves identity, they choose a password
 *   membership      → INVITED becomes ACTIVE, role already assigned
 *
 * Every step writes an audit event, and every query is filtered by
 * `session.tenant.id` — never by an id that arrived from the browser.
 */

export type ActionResult =
  | { ok: true; message: string; detail?: string; inviteLink?: string; whatsappUrl?: string }
  | { ok: false; error: string; inviteLink?: string; whatsappUrl?: string };

// The invitation form's rules (name, Indian mobile, optional email, dates)
// live in @flowhrms/validation (employees.ts): inviteEmployeeSchema.

// --------------------------------------------------------------- invite

export async function inviteEmployeeAction(
  input: InviteEmployeeInput,
): Promise<ActionResult> {
  const parsed = inviteEmployeeSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the details." };
  }
  const data = parsed.data;

  const { session, decision } = await checkAccess({
    module: "EMPLOYEES",
    permission: "employees.manage",
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  // Already "+91XXXXXXXXXX" and lower-cased by the schema.
  const mobile = data.mobile;
  const email = data.email ?? null;
  const employeeCode = data.employeeCode
    ? normaliseEmployeeCode(data.employeeCode)
    : null;

  const db = getDb();
  const tenantId = session.tenant.id;

  // Everything referenced must belong to this tenant. The ids come from a
  // form and are therefore untrusted (Product Constitution §2).
  const designation = await db.designation.findFirst({
    where: { id: data.designationId, tenantId, isActive: true },
    include: { role: true },
  });
  if (!designation) return { ok: false, error: "That designation is no longer available." };
  const role = designation.role;
  // Nobody may add a person with more access than they have themselves —
  // otherwise "Add employee" is a way to mint an Owner.
  const rank = await sessionRankFn(session);
  if (lacksRolePermissions(rank, { roleKey: session.membership.roleKey, permissions: session.permissions }, role.key)) {
    return { ok: false, error: GIVE_REFUSAL };
  }
  if (rank(role.key) > rank(session.membership.roleKey)) {
    return {
      ok: false,
      error: `You can't add someone with more access than your own. ${designation.name} has ${role.name} access.`,
    };
  }

  if (data.photoPath && (!mediaPathOk(data.photoPath, tenantId, "photos") || !(await mediaExists(data.photoPath)))) {
    return { ok: false, error: "The photo didn't upload properly. Take or choose it again." };
  }

  for (const [label, id, count] of [
    ["department", data.departmentId, () => db.department.count({ where: { id: data.departmentId!, tenantId } })],
    ["manager", data.reportingToId, () => db.tenantMembership.count({ where: { id: data.reportingToId!, tenantId } })],
    ["location", data.branchId, () => db.branch.count({ where: { id: data.branchId!, tenantId } })],
    ["shift", data.shiftId, () => db.shift.count({ where: { id: data.shiftId!, tenantId } })],
  ] as const) {
    if (id && (await count()) === 0) {
      return { ok: false, error: `That ${label} is no longer available.` };
    }
  }

  // ---- duplicates -------------------------------------------------------
  // Checked in this tenant first (where we may name the colleague), then
  // platform-wide (where we may not say who, or even that they exist).
  if (employeeCode) {
    const clash = await db.tenantMembership.findFirst({
      where: { tenantId, employeeCode },
      include: { user: true },
    });
    if (clash) {
      return {
        ok: false,
        error: describeClash({
          inThisTenant: true,
          heldElsewhere: false,
          field: "employeeCode",
          holderName: clash.user.displayName,
        })!,
      };
    }
  }

  for (const [field, value] of [
    ["email", email],
    ["mobile", mobile],
  ] as const) {
    if (!value) continue;
    const holder = await db.user.findFirst({
      where: field === "email" ? { email: value } : { phone: value },
      include: { memberships: { where: { tenantId }, include: { user: true } } },
    });
    if (!holder) continue;

    const here = holder.memberships[0];
    const message = describeClash({
      inThisTenant: Boolean(here),
      heldElsewhere: true,
      field,
      holderName: here ? holder.displayName : undefined,
    });
    if (message) return { ok: false, error: message };
  }

  // ---- the auth account -------------------------------------------------
  // With an email, the account is created up front so the person exists to
  // be signed in later. Without one, the mobile is their identity: the
  // account is made INSIDE the records' transaction below, under a hidden
  // address nobody sees, so a failure leaves nothing behind.
  const inviter = { invited_by: session.user.displayName, tenant: session.tenant.name };
  let authUserId: string | null = null;
  if (email) {
    const admin = getSupabaseAdmin();
    if (!admin) return { ok: false, error: ADMIN_KEY_MISSING };

    const created = await admin.auth.admin.createUser({
      email,
      // Confirmed because WE verified them: an admin at their employer
      // entered the address. The invitation token is the proof of control.
      email_confirm: true,
      // Unguessable and never shown. Replaced when they accept.
      password: randomBytes(24).toString("base64url"),
      user_metadata: inviter,
    });

    if (created.error) {
      const detail = created.error.message ?? "";
      if (/already|registered|exists/i.test(detail)) {
        return {
          ok: false,
          error: "This email address can't be used here. Use a different one for this person.",
        };
      }
      return { ok: false, error: `The sign-in account couldn't be created: ${detail}` };
    }
    authUserId = created.data.user?.id ?? null;
  }

  // ---- the records ------------------------------------------------------
  // Whichever sign-in account this call made, so a failure can delete it.
  const made: { authId: string | null } = { authId: email ? authUserId : null };
  let membership;
  try {
    membership = await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          authUserId,
          email,
          phone: mobile,
          displayName: data.displayName,
          status: "INVITED",
        },
      });
      if (!email) {
        const admin = getSupabaseAdmin();
        if (!admin) throw new SignInSetupError(ADMIN_KEY_MISSING);
        const created = await admin.auth.admin.createUser({
          email: hiddenSignInAddress(user.id),
          email_confirm: true,
          password: randomBytes(24).toString("base64url"),
          user_metadata: inviter,
        });
        if (created.error || !created.data.user) {
          throw new SignInSetupError("The sign-in account couldn't be created. Try again.");
        }
        made.authId = created.data.user.id;
        await tx.user.update({ where: { id: user.id }, data: { authUserId: made.authId } });
      }
      return tx.tenantMembership.create({
        data: {
          tenantId,
          userId: user.id,
          roleId: role.id,
          status: "INVITED",
          employeeCode,
          departmentId: data.departmentId ?? null,
          designation: designation.name,
          designationId: designation.id,
          photoPath: data.photoPath ?? null,
          bloodGroup: data.bloodGroup ?? null,
          reportingToId: data.reportingToId ?? null,
          joinedOn: data.joinedOn ? new Date(`${data.joinedOn}T00:00:00.000Z`) : null,
          employmentType: data.employmentType,
          branchId: data.branchId ?? null,
          shiftId: data.shiftId ?? null,
        },
        include: { user: true },
      });
    }, { timeout: 15_000, maxWait: 10_000 });
  } catch (err) {
    // The rows rolled back; do not leave the sign-in account we just made.
    if (made.authId) {
      try {
        await getSupabaseAdmin()?.auth.admin.deleteUser(made.authId);
      } catch {
        console.error("[INVITE_AUTH_CLEANUP_FAILED] A sign-in account made for a failed invitation could not be deleted.");
      }
    }
    if (err instanceof SignInSetupError) return { ok: false, error: err.message };
    throw err;
  }

  await recordAuditEvent(session, {
    action: "employee.invited",
    entityType: "membership",
    entityId: membership.id,
    after: {
      name: data.displayName,
      role: role.name,
      designation: designation.name,
      employeeCode,
      hasEmail: Boolean(email),
      employmentType: data.employmentType,
    },
    metadata: { channel: email ? "EMAIL" : "LINK", authAccount: Boolean(authUserId) },
  });

  revalidatePath("/admin/employees");

  if (!email) {
    // Nothing is emailed: the admin gets the link, and WhatsApp on their page.
    try {
      const issued = await issueLinkInvite(fromSession(session), {
        membershipId: membership.id,
        isResend: false,
      });
      const link = issued.link;
      // The token just issued is opened in WhatsApp as it is: no second one.
      const whatsappUrl = await gatedWhatsappUrl(session, await loadRecordScope(session), {
        membershipId: membership.id,
        userId: membership.userId,
        phone: membership.user.phone,
        name: membership.user.displayName,
        link,
        inviteId: issued.inviteId,
      });
      return {
        ok: true,
        message: `${data.displayName} is on your team.`,
        detail:
          "No email address, so nothing was emailed. Send them the invitation on WhatsApp, or copy the link. They'll sign in with their mobile number.",
        inviteLink: link,
        whatsappUrl,
      };
    } catch {
      return {
        ok: true,
        message: `${data.displayName} is on your team.`,
        detail:
          "The invitation couldn't be made just now. Open their page and press Send invitation.",
      };
    }
  }

  const delivery = await issueInvite({
    session,
    membershipId: membership.id,
    employeeName: membership.user.displayName,
    email,
    isResend: false,
  });

  return delivery.sent
    ? {
        ok: true,
        message: `${data.displayName} is on your team.`,
        detail: `An invitation is on its way to ${email}. They'll set their own password.`,
        inviteLink: delivery.link ?? undefined,
      }
    : {
        ok: true,
        message: `${data.displayName} is on your team.`,
        detail: delivery.reason,
        inviteLink: delivery.link ?? undefined,
      };
}

// ------------------------------------------------------- issue / resend

/**
 * The wa.me address for a link just issued, only for a viewer who may see
 * this person's number (the Show button's rule). It carries the full number,
 * so each one returned is audited, naming the membership and never the
 * number or the link. Anyone else gets undefined and still has the link.
 */
async function gatedWhatsappUrl(
  session: IssueInput["session"],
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

/** The sign-in account step failed; its message is safe to show. */
class SignInSetupError extends Error {}

function fromSession(session: IssueInput["session"]): InviteFrom {
  return {
    tenantId: session.tenant.id,
    companyName: session.tenant.name,
    timeZone: session.tenant.timezone,
    invitedByUserId: session.user.id,
    invitedByName: session.user.displayName,
  };
}

interface IssueInput {
  session: Awaited<ReturnType<typeof checkAccess>>["session"];
  membershipId: string;
  employeeName: string;
  email: string;
  isResend: boolean;
}

/**
 * Send an invitation from the signed-in admin (deliver.ts does the work).
 * A self-serve company's invitations are held until its owner confirms
 * their email; they go out by themselves when that happens (held.ts).
 */
async function issueInvite(input: IssueInput): Promise<InviteDelivery> {
  // Read fresh, not from the session: the owner may have confirmed a
  // moment ago in another tab.
  const tenant = await getDb().tenant.findUnique({
    where: { id: input.session.tenant.id },
    select: { selfSignup: true, ownerEmailVerifiedAt: true },
  });
  if (tenant && invitationsHeld(tenant)) {
    return { sent: false, link: null, reason: INVITE_HELD_REASON };
  }
  return deliverInvite(
    {
      tenantId: input.session.tenant.id,
      companyName: input.session.tenant.name,
      timeZone: input.session.tenant.timezone,
      invitedByUserId: input.session.user.id,
      invitedByName: input.session.user.displayName,
    },
    {
      membershipId: input.membershipId,
      employeeName: input.employeeName,
      email: input.email,
      isResend: input.isResend,
    },
  );
}

export async function resendInviteAction(input: {
  membershipId: string;
}): Promise<ActionResult> {
  const { session, decision } = await checkAccess({
    module: "EMPLOYEES",
    permission: "employees.manage",
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  const db = getDb();
  const membership = await db.tenantMembership.findFirst({
    where: { id: input.membershipId, tenantId: session.tenant.id },
    include: {
      user: true,
      invites: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!membership) return { ok: false, error: "That employee is no longer available." };
  const latest = membership.invites[0];
  if (latest) {
    const gate = canResendInvite(
      {
        status: latest.status,
        resendCount: latest.resendCount,
        lastResendAt: latest.lastResendAt,
      },
      new Date(),
    );
    if (!gate.allowed) return { ok: false, error: gate.reason };
  }

  // No email: a fresh LINK invitation, passed on by the admin (WhatsApp).
  if (!membership.user.email) {
    if (membership.status !== "INVITED") {
      return { ok: false, error: `${membership.user.displayName} has already joined.` };
    }
    const issued = await issueLinkInvite(fromSession(session), {
      membershipId: membership.id,
      isResend: true,
    });
    await recordAuditEvent(session, {
      action: "employee.invite_resent",
      entityType: "membership",
      entityId: membership.id,
      metadata: { channel: "LINK", attempt: (latest?.resendCount ?? 0) + 1, delivered: false },
    });
    revalidatePath("/admin/employees");
    revalidatePath(`/admin/employees/${membership.id}`);
    return {
      ok: true,
      message: "New invitation link ready.",
      detail: "Send it on WhatsApp or copy it. The previous link no longer works.",
      inviteLink: issued.link,
    };
  }

  const delivery = await issueInvite({
    session,
    membershipId: membership.id,
    employeeName: membership.user.displayName,
    email: membership.user.email,
    isResend: true,
  });

  await recordAuditEvent(session, {
    action: "employee.invite_resent",
    entityType: "membership",
    entityId: membership.id,
    metadata: {
      to: membership.user.email,
      attempt: (latest?.resendCount ?? 0) + 1,
      delivered: delivery.sent,
    },
  });

  revalidatePath("/admin/employees");
  revalidatePath(`/admin/employees/${membership.id}`);

  const whatsappUrl = delivery.link
    ? await gatedWhatsappUrl(session, await loadRecordScope(session), {
        membershipId: membership.id,
        userId: membership.userId,
        phone: membership.user.phone,
        name: membership.user.displayName,
        link: delivery.link,
      })
    : undefined;

  return delivery.sent
    ? {
        ok: true,
        whatsappUrl,
        message: "Invitation sent again.",
        detail: `To ${membership.user.email}. The previous link no longer works.`,
        inviteLink: delivery.link ?? undefined,
      }
    : {
        ok: false,
        error: delivery.reason ?? "The email didn't go through.",
        inviteLink: delivery.link ?? undefined,
        whatsappUrl,
      };
}

// ----------------------------------------------- invitation on WhatsApp

export type WhatsAppInviteResult = { ok: true; url: string } | { ok: false; error: string };

/**
 * "Send invitation on WhatsApp" for someone with no email. Makes a fresh
 * LINK invitation (the old link stops working) and returns the wa.me
 * address that opens WhatsApp with the message typed out.
 *
 * The URL carries the FULL mobile number, so it is only given to someone
 * who may both invite and see that number on the employee screen: the same
 * rule as the Show button. Anyone else is refused before anything is made
 * or logged. The audit record names the membership and invitation, never
 * the number or the link.
 */
export async function sendInviteOnWhatsAppAction(
  membershipId: string,
): Promise<WhatsAppInviteResult> {
  const { session, decision } = await checkAccess({
    module: "EMPLOYEES",
    permission: "employees.manage",
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  const db = getDb();
  const membership = await db.tenantMembership.findFirst({
    where: { id: membershipId, tenantId: session.tenant.id },
    include: { user: true, invites: { orderBy: { createdAt: "desc" }, take: 1 } },
  });
  if (!membership) return { ok: false, error: "That employee is no longer available." };

  const scope = await loadRecordScope(session);
  const mayReadNumber = showMobileButton({
    session,
    targetUserId: membership.userId,
    hasPhone: Boolean(membership.user.phone),
    screen: "employee",
    sameCompany: true,
    inReportingLine: scope === "all" || scope.has(membership.id),
  });
  if (!mayReadNumber) return { ok: false, error: "You can't send this invitation on WhatsApp." };

  if (membership.user.email) {
    return { ok: false, error: "They have an email address, so their invitation goes by email. Use Send again." };
  }
  if (membership.status !== "INVITED") {
    return { ok: false, error: `${membership.user.displayName} has already joined.` };
  }

  const latest = membership.invites[0];
  if (latest) {
    const gate = canResendInvite(
      { status: latest.status, resendCount: latest.resendCount, lastResendAt: latest.lastResendAt },
      new Date(),
    );
    if (!gate.allowed) return { ok: false, error: gate.reason };
  }

  const message = {
    phone: membership.user.phone,
    employeeName: membership.user.displayName,
    companyName: session.tenant.name,
  };
  // Check the number is one WhatsApp can use before a link is made for it.
  if (!whatsappInviteUrl({ ...message, link: "https://invalid.example/" })) {
    return { ok: false, error: "There's no valid mobile number on file for them." };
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

  revalidatePath("/admin/employees");
  revalidatePath(`/admin/employees/${membership.id}`);
  return { ok: true, url };
}

// ------------------------------------------------- resend every expired

export interface BulkResendRow {
  membershipId: string;
  name: string;
  email: string | null;
  sent: boolean;
  /** Why it wasn't emailed (no address, sent too often, mail failed). */
  reason?: string;
  /** The fresh link, to copy or share; present even when the email failed. */
  link?: string;
  /** Opens WhatsApp with the invitation typed out, when the mobile allows. */
  whatsappUrl?: string;
  /**
   * No email, so nothing was sent from here: the viewer may press "Send
   * invitation on WhatsApp" for this person (sendInviteOnWhatsAppAction).
   * Never carries the number.
   */
  whatsappAvailable?: boolean;
}

export type BulkResendResult =
  | { ok: true; results: BulkResendRow[]; remaining: number }
  | { ok: false; error: string };

/**
 * "Send them all again": a fresh invitation for everyone whose link expired,
 * by the same rules as each person's own Send again button (five resends at
 * most, two minutes apart, an activity record each). One press sends up to
 * BULK_RESEND_LIMIT; the result says how many are left.
 */
export async function resendExpiredInvitesAction(): Promise<BulkResendResult> {
  const { session, decision } = await checkAccess({
    module: "EMPLOYEES",
    permission: "employees.manage",
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  const db = getDb();
  const tenant = await db.tenant.findUnique({
    where: { id: session.tenant.id },
    select: { selfSignup: true, ownerEmailVerifiedAt: true },
  });
  if (tenant && invitationsHeld(tenant)) return { ok: false, error: INVITE_HELD_REASON };

  const visible = visibleIds(await loadRecordScope(session), session.membership.id);
  const everyone = await expiredInvites(db, session.tenant.id, visible);
  if (everyone.length === 0) return { ok: false, error: "No invitation has expired. Nothing to send." };
  const batch = everyone.slice(0, BULK_RESEND_LIMIT);

  const results: BulkResendRow[] = [];
  for (const person of batch) {
    const row: BulkResendRow = { membershipId: person.membershipId, name: person.name, email: person.email, sent: false };
    results.push(row);
    if (!person.email) {
      // Their invitation goes by WhatsApp, made when the admin presses it.
      // The list is already limited to people this viewer can see.
      row.whatsappAvailable = showMobileButton({
        session,
        targetUserId: person.userId,
        hasPhone: Boolean(person.phone),
        screen: "employee",
        sameCompany: true,
        inReportingLine: true,
      });
      row.reason = row.whatsappAvailable
        ? "No email address. Send the invitation on WhatsApp."
        : "No email address, and you can't send on WhatsApp for them. Ask an admin.";
      continue;
    }
    const gate = canResendInvite(
      { status: "PENDING", resendCount: person.resendCount, lastResendAt: person.lastResendAt },
      new Date(),
    );
    if (!gate.allowed) {
      row.reason = gate.reason;
      continue;
    }
    try {
      const delivery = await issueInvite({
        session,
        membershipId: person.membershipId,
        employeeName: person.name,
        email: person.email,
        isResend: true,
      });
      row.sent = delivery.sent;
      if (!delivery.sent) row.reason = delivery.reason ?? "The email didn't go through.";
      if (delivery.link) {
        row.link = delivery.link;
        row.whatsappUrl = await gatedWhatsappUrl(session, "all", {
          membershipId: person.membershipId,
          userId: person.userId,
          phone: person.phone,
          name: person.name,
          link: delivery.link,
          // The list is already limited to what this viewer can see.
          inReportingLine: true,
        });
      }
      await recordAuditEvent(session, {
        action: "employee.invite_resent",
        entityType: "membership",
        entityId: person.membershipId,
        metadata: { to: person.email, attempt: person.resendCount + 1, delivered: delivery.sent, bulk: true },
      });
    } catch {
      row.reason = "Couldn't create a new invitation. Try this person from their own page.";
    }
  }

  revalidatePath("/admin/employees");
  return { ok: true, results, remaining: everyone.length - batch.length };
}

// -------------------------------------------------------------- revoke

export async function revokeInviteAction(input: {
  membershipId: string;
}): Promise<ActionResult> {
  const { session, decision } = await checkAccess({
    module: "EMPLOYEES",
    permission: "employees.manage",
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  const db = getDb();
  const membership = await db.tenantMembership.findFirst({
    where: { id: input.membershipId, tenantId: session.tenant.id },
    include: { user: true },
  });
  if (!membership) return { ok: false, error: "That employee is no longer available." };

  const { count } = await db.employeeInvite.updateMany({
    where: {
      membershipId: membership.id,
      tenantId: session.tenant.id,
      status: "PENDING",
    },
    data: { status: "REVOKED", revokedAt: new Date() },
  });

  if (count === 0) {
    return { ok: false, error: "There's no invitation waiting for them." };
  }

  await recordAuditEvent(session, {
    action: "employee.invite_revoked",
    entityType: "membership",
    entityId: membership.id,
    metadata: { invitesRevoked: count },
  });

  revalidatePath("/admin/employees");
  revalidatePath(`/admin/employees/${membership.id}`);

  return {
    ok: true,
    message: "Invitation withdrawn.",
    detail: `The link sent to ${membership.user.displayName} no longer works.`,
  };
}

// ---------------------------------------------------------- deactivate

const deactivateSchema = z.object({
  membershipId: z.string().uuid(),
  reason: z.string().trim().min(1, "Say why — the record keeps it.").max(500),
});

/**
 * Deactivation, not deletion. Their attendance, leave and payslips are
 * evidence and stay exactly as recorded (Product Constitution §3).
 */
export async function deactivateEmployeeAction(
  input: z.input<typeof deactivateSchema>,
): Promise<ActionResult> {
  const parsed = deactivateSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the details." };
  }

  const { session, decision } = await checkAccess({
    module: "EMPLOYEES",
    permission: "employees.manage",
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  const db = getDb();
  const membership = await db.tenantMembership.findFirst({
    where: { id: parsed.data.membershipId, tenantId: session.tenant.id },
    include: { user: true, role: true, headOfDepartments: true },
  });
  if (!membership) return { ok: false, error: "That employee is no longer available." };
  if (membership.status === "DEACTIVATED") {
    return { ok: false, error: `${membership.user.displayName} is already deactivated.` };
  }

  // Not yourself, nobody above you, never the last owner — the same rules
  // as the Status field on their record (src/lib/employees/guard.ts).
  const refusal = statusChangeRefusal({
    rank: await sessionRankFn(session),
    actor: { userId: session.user.id, roleKey: session.membership.roleKey, permissions: session.permissions },
    person: {
      userId: membership.userId,
      roleKey: membership.role.key,
      status: membership.status,
      name: membership.user.displayName,
    },
    nextStatus: "DEACTIVATED",
    otherActiveOwners:
      membership.role.key === "OWNER" ? await otherActiveOwners(session.tenant.id, membership.id) : 1,
  });
  if (refusal) return { ok: false, error: refusal };

  const { departmentsLeftWithoutHead: headOf } = await db.$transaction(async (tx) => {
    await tx.tenantMembership.update({
      where: { id: membership.id },
      data: { status: "DEACTIVATED" },
    });
    return applyLeaving(tx, {
      tenantId: session.tenant.id,
      membershipId: membership.id,
      userId: membership.userId,
      status: "DEACTIVATED",
      headOf: membership.headOfDepartments,
    });
  });
  await endSessions(membership.user.authUserId);

  await recordAuditEvent(session, {
    action: "employee.deactivated",
    entityType: "membership",
    entityId: membership.id,
    reason: parsed.data.reason,
    before: { status: membership.status },
    after: { status: "DEACTIVATED" },
    metadata: { departmentsLeftWithoutHead: headOf },
  });

  revalidatePath("/admin/employees");
  revalidatePath(`/admin/employees/${membership.id}`);

  return {
    ok: true,
    message: `${membership.user.displayName} is deactivated.`,
    detail:
      headOf.length > 0
        ? `Their attendance and payslips are kept. ${headOf.join(" and ")} now has no head — approvals there go to admins until you name one.`
        : "They can't sign in. Their attendance, leave and payslips are kept exactly as recorded.",
  };
}
