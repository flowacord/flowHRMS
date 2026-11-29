"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { checkAccess } from "@/lib/authz/guard";
import { getSupabaseAdmin, ADMIN_KEY_MISSING } from "@/lib/supabase/admin";
import { privilegeRank } from "@/lib/catalog";
import { inviteEmployeeSchema, type InviteEmployeeInput } from "@flowhrms/validation";
import { mediaExists } from "@/lib/media/urls";
import { mediaPathOk } from "@/lib/media/bucket";
import { deliverInvite, type InviteDelivery } from "./deliver";
import { BULK_RESEND_LIMIT, expiredInvites } from "./expired";
import { whatsappInviteUrl } from "./whatsapp";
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
  if (privilegeRank(role.key) > privilegeRank(session.membership.roleKey)) {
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
  // Created up front so the person exists to be signed in later. Without an
  // email there is nothing for Supabase to key on, so the employee record
  // is created anyway and the screen says plainly that they cannot sign in
  // yet — an SME hires people who have no email address, and their
  // attendance still has to be recorded.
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
      user_metadata: { invited_by: session.user.displayName, tenant: session.tenant.name },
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
  const membership = await db.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        authUserId,
        email,
        phone: mobile,
        displayName: data.displayName,
        status: "INVITED",
      },
    });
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
  });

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
    return {
      ok: true,
      message: `${data.displayName} is on your team.`,
      detail:
        "No email address, so no invitation was sent. Add an email on their profile when you have one, and they'll be able to sign in.",
    };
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
  if (!membership.user.email) {
    return {
      ok: false,
      error: "No email address on file. Add one on their profile first.",
    };
  }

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
    ? (whatsappInviteUrl({
        phone: membership.user.phone,
        employeeName: membership.user.displayName,
        companyName: session.tenant.name,
        link: delivery.link,
      }) ?? undefined)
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
      row.reason = "No email address. Add one on their profile.";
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
        row.whatsappUrl =
          whatsappInviteUrl({
            phone: person.phone,
            employeeName: person.name,
            companyName: session.tenant.name,
            link: delivery.link,
          }) ?? undefined;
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
    actor: { userId: session.user.id, roleKey: session.membership.roleKey },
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
