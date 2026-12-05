"use server";

import { revalidatePath } from "next/cache";
import { indianMobileE164 } from "@flowhrms/validation";
import { getDb } from "@/lib/db";
import { normaliseEmail } from "@/lib/invites/policy";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { provisionTenant } from "./provision";
import { LockoutRefused, redeemLockoutCode } from "./lockout-code";
import { PLATFORM_APPROVAL_EMAIL, lockoutPrecondition } from "./lockout-policy";
import { companyDeleteDeps, deleteCompanyEverywhere, type DeleteCompanyReport } from "./delete-company";
import type { DemoRequestStatusKey } from "./demo-requests";

type Result =
  | { ok: true; message: string; detail?: string; inviteLink?: string }
  | { ok: false; error: string; field?: string };

/** Create a customer company from the platform area. */
export async function createTenantAction(input: {
  name: string;
  ownerName: string;
  ownerEmail: string;
  /**
   * The owner's mobile, E.164 from the MobileInput. Required for a new
   * owner; ignored when the email already has an account (they keep theirs).
   */
  ownerMobile: string;
  slug?: string;
  timezone?: string;
  fromDemoRequestId?: string;
}): Promise<Result> {
  const session = await requirePlatformAdmin();
  const db = getDb();

  // A new owner needs a mobile (their sign-in, locked afterwards). An owner
  // whose email already has an account keeps the number they have:
  // provisionTenant would not use a typed one, so it is neither checked nor
  // passed on (it may even be someone else's), and the result says so.
  const ownerExists = Boolean(
    await db.user.findUnique({ where: { email: normaliseEmail(input.ownerEmail) }, select: { id: true } }),
  );
  let ownerMobile: string | undefined;
  if (!ownerExists) {
    const mobile = indianMobileE164.safeParse(input.ownerMobile);
    if (!mobile.success) {
      return { ok: false, error: mobile.error.issues[0]?.message ?? "Enter the owner's mobile number.", field: "ownerMobile" };
    }
    ownerMobile = mobile.data;
  }
  const mobileIgnored = ownerExists && Boolean(input.ownerMobile?.trim());

  const origin =
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ??
    "https://hrms.flowacord.com";

  const result = await provisionTenant(db, {
    name: input.name,
    ownerName: input.ownerName,
    ownerEmail: input.ownerEmail,
    ownerMobile,
    slug: input.slug,
    timezone: input.timezone,
    origin,
    actor: { type: "USER", userId: session.user.id, via: "platform area" },
  });

  if (!result.ok) return { ok: false, error: result.error };

  // Close the loop when this came from an enquiry, so the inbox reflects
  // reality without anyone having to remember.
  if (input.fromDemoRequestId) {
    await db.demoRequest.updateMany({
      where: { id: input.fromDemoRequestId, status: { not: "CONVERTED" } },
      data: {
        status: "CONVERTED",
        handledById: session.user.id,
        handledAt: new Date(),
      },
    });
  }

  revalidatePath("/platform");
  revalidatePath("/platform/enquiries");

  const notes = [
    result.alsoOwns.length
      ? `Note: this email already belongs to ${result.alsoOwns.join(", ")}. They now have both.`
      : "Send the owner the link below. It works once, for 7 days.",
    mobileIgnored ? "They keep their own mobile number; the one typed here was not used." : null,
  ];

  return {
    ok: true,
    message: `${input.name.trim()} is set up.`,
    detail: notes.filter(Boolean).join(" "),
    inviteLink: result.inviteLink,
  };
}

/**
 * Suspend or restore a company.
 *
 * Suspending stops everyone in it signing in, because getAppSession()
 * resolves no membership when the tenant is not ACTIVE. Nothing is deleted
 * — attendance, payroll and documents stay exactly as recorded — and
 * restoring puts it all back. That is the difference between "they stopped
 * paying" and "they left", and the two must not be the same button.
 *
 * Suspending needs the code emailed to info@flowacord.com
 * (requestLockoutCodeAction, then this with the code), whoever is asking —
 * owner decision, 30 Sept 2026. The reason is the one given when the code
 * was sent. Restoring lets people back in, so it needs only a reason.
 */
export async function setTenantStatusAction(input: {
  tenantId: string;
  status: "ACTIVE" | "SUSPENDED";
  /** Restoring. */
  reason?: string;
  /** Suspending: the code emailed to info@flowacord.com, and its id. */
  codeId?: string;
  code?: string;
}): Promise<Result> {
  const session = await requirePlatformAdmin();
  const db = getDb();

  if (input.status === "SUSPENDED") {
    if (!input.codeId || !input.code?.trim()) {
      return { ok: false, error: `Suspending needs the code emailed to ${PLATFORM_APPROVAL_EMAIL}.` };
    }
    const redeemed = await redeemLockoutCode(
      { codeId: input.codeId, code: input.code, actorId: session.user.id, tenantId: input.tenantId, action: "SUSPEND" },
      async (tx, reason) => {
        const tenant = await tx.tenant.findUnique({ where: { id: input.tenantId } });
        if (!tenant) throw new LockoutRefused("That company no longer exists.");
        const refusal = lockoutPrecondition("SUSPEND", tenant, new Date());
        if (refusal) throw new LockoutRefused(refusal);
        await tx.tenant.update({ where: { id: tenant.id }, data: { status: "SUSPENDED" } });
        await tx.auditEvent.create({
          data: {
            tenantId: tenant.id,
            actorUserId: session.user.id,
            actorType: "USER",
            action: "tenant.suspended",
            entityType: "tenant",
            entityId: tenant.id,
            reason,
            before: { status: tenant.status },
            after: { status: "SUSPENDED" },
            metadata: { confirmedWith: `code emailed to ${PLATFORM_APPROVAL_EMAIL}`, codeId: input.codeId },
          },
        });
        return tenant.name;
      },
    );
    if (!redeemed.ok) return { ok: false, error: redeemed.error };
    revalidatePath("/platform");
    revalidatePath(`/platform/companies/${input.tenantId}`);
    return {
      ok: true,
      message: `${redeemed.value} is suspended. Nobody there can sign in.`,
      detail: "Their data is untouched and comes back when you restore them.",
    };
  }

  const reason = input.reason?.trim();
  if (!reason) {
    return { ok: false, error: "Say why. It goes on the record." };
  }
  const tenant = await db.tenant.findUnique({ where: { id: input.tenantId } });
  if (!tenant) return { ok: false, error: "That company no longer exists." };
  if (tenant.status === "ACTIVE") {
    return { ok: true, message: `${tenant.name} is already active.` };
  }

  await db.tenant.update({
    where: { id: tenant.id },
    data: { status: "ACTIVE" },
  });

  await db.auditEvent.create({
    data: {
      tenantId: tenant.id,
      actorUserId: session.user.id,
      actorType: "USER",
      action: "tenant.restored",
      entityType: "tenant",
      entityId: tenant.id,
      reason,
      before: { status: tenant.status },
      after: { status: "ACTIVE" },
    },
  });

  revalidatePath("/platform");
  revalidatePath(`/platform/companies/${tenant.id}`);

  return { ok: true, message: `${tenant.name} is active again.` };
}

/**
 * Delete a company and everything belonging to it, for good
 * (lib/platform/delete-company.ts says what goes and what is kept).
 *
 * Like suspending, it needs the code emailed to info@flowacord.com
 * (requestLockoutCodeAction with action DELETE, then this with the code),
 * and the company's slug typed again — owner decision, 17 Nov 2026. The
 * reason is the one given when the code was sent.
 *
 * The record of the delete is Flowacord's (no company link — the company is
 * gone). It names the company as `closedCompany`, like the detached security
 * log, so the account-purge job removes it with them after a year.
 */
export async function deleteCompanyAction(input: {
  tenantId: string;
  confirmSlug: string;
  codeId: string;
  code: string;
}): Promise<Result> {
  const session = await requirePlatformAdmin();
  if (!input.codeId || !input.code?.trim()) {
    return { ok: false, error: `Deleting a company needs the code emailed to ${PLATFORM_APPROVAL_EMAIL}.` };
  }
  const db = getDb();
  const before = await db.tenant.findUnique({ where: { id: input.tenantId }, select: { slug: true } });
  if (!before) return { ok: false, error: "That company no longer exists." };
  if (input.confirmSlug?.trim() !== before.slug) {
    return { ok: false, error: `Type ${before.slug} exactly to confirm.` };
  }

  const redeemed = await redeemLockoutCode(
    { codeId: input.codeId, code: input.code, actorId: session.user.id, tenantId: input.tenantId, action: "DELETE" },
    async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: input.tenantId } });
      if (!tenant) throw new LockoutRefused("That company no longer exists.");
      const refusal = lockoutPrecondition("DELETE", tenant, new Date());
      if (refusal) throw new LockoutRefused(refusal);
      return { name: tenant.name, slug: tenant.slug, status: tenant.status, plan: tenant.plan };
    },
  );
  if (!redeemed.ok) return { ok: false, error: redeemed.error };
  const company = redeemed.value;

  let report: DeleteCompanyReport;
  try {
    report = await deleteCompanyEverywhere(companyDeleteDeps(), input.tenantId);
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error))
      .replace(/postgres(ql)?:\/\/\S*/gi, "[redacted]")
      .slice(0, 200);
    console.error(`[platform] deleting company ${input.tenantId} failed: ${why}`);
    // The rows are deleted in one transaction, so a failure there changed nothing.
    await db.auditEvent
      .create({
        data: {
          tenantId: input.tenantId,
          actorUserId: session.user.id,
          actorType: "USER",
          action: "tenant.delete_failed",
          entityType: "tenant",
          entityId: input.tenantId,
          reason: redeemed.reason,
          metadata: { codeId: input.codeId, error: why },
        },
      })
      .catch(() => undefined);
    return {
      ok: false,
      error: "The company couldn't be deleted, and nothing was changed. The code is used up — ask for a new one to try again.",
    };
  }

  await db.auditEvent.create({
    data: {
      tenantId: null,
      actorUserId: session.user.id,
      actorType: "USER",
      action: "tenant.deleted",
      entityType: "tenant",
      entityId: input.tenantId,
      reason: redeemed.reason,
      before: { name: company.name, slug: company.slug, status: company.status, plan: company.plan },
      metadata: {
        closedCompany: { id: input.tenantId, name: company.name },
        confirmedWith: `code emailed to ${PLATFORM_APPROVAL_EMAIL}`,
        codeId: input.codeId,
        memberships: report.memberships,
        usersRemoved: report.usersRemoved,
        auditEventsKept: report.auditEventsKept,
        signIns: report.signIns,
        files: report.files,
      },
    },
  });

  revalidatePath("/platform");
  revalidatePath(`/platform/companies/${input.tenantId}`);

  const left: string[] = [];
  if (report.files.failed > 0) {
    left.push(`${report.files.failed} file${report.files.failed === 1 ? "" : "s"} couldn't be removed and will show in the weekly orphaned-file report`);
  }
  if (report.signIns.failed.length > 0) {
    left.push(`${report.signIns.failed.length} sign-in${report.signIns.failed.length === 1 ? "" : "s"} couldn't be removed (listed in the activity record)`);
  }
  return {
    ok: true,
    message: `${company.name} is deleted.`,
    detail:
      `Removed ${report.memberships} ${report.memberships === 1 ? "person" : "people"}, ` +
      `${report.signIns.deleted} sign-in${report.signIns.deleted === 1 ? "" : "s"} and ` +
      `${report.files.deleted} file${report.files.deleted === 1 ? "" : "s"}.` +
      (left.length ? ` ${left.join("; ")}.` : ""),
  };
}

/** Move an enquiry along, with a note about what happened. */
export async function updateDemoRequestAction(input: {
  id: string;
  status: DemoRequestStatusKey;
  note?: string;
}): Promise<Result> {
  const session = await requirePlatformAdmin();
  const db = getDb();

  const existing = await db.demoRequest.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "That enquiry no longer exists." };

  await db.demoRequest.update({
    where: { id: input.id },
    data: {
      status: input.status,
      handledById: session.user.id,
      handledAt: new Date(),
      handledNote: input.note?.trim() || existing.handledNote,
    },
  });

  await db.auditEvent.create({
    data: {
      // Platform-level: this enquiry belongs to no company.
      tenantId: null,
      actorUserId: session.user.id,
      actorType: "USER",
      action: "demo_request.updated",
      entityType: "demo_request",
      entityId: input.id,
      before: { status: existing.status },
      after: { status: input.status },
    },
  });

  revalidatePath("/platform/enquiries");
  return { ok: true, message: "Updated." };
}
