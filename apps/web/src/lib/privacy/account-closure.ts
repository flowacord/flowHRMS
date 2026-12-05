import "server-only";

import { getDb } from "@/lib/db";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { emailConfigured, sendMail } from "@/lib/email/send";
import { applyLeaving, endSessions } from "@/lib/employees/leaving";
import { removeStoredFile } from "@/lib/storage/remove";
import { maskMobile } from "@flowhrms/validation";
import type { Prisma } from "@/generated/prisma/client";
import { maskAuditPhones, maskPhonesInText, maskStoredPhone } from "@/lib/audit/mask-phones";
import { cancelOpenMobileChangeFor } from "@/lib/users/mobile-change/service";
import { withMobileChangeAllowance } from "@/lib/users/mobile-lock";
import { isAccountDeletionRequest } from "@/lib/consent/requests";
import { buildDeletionPlan } from "./deletion-plan";
import { readPersonSnapshot } from "./snapshot";
import {
  ACCOUNT_RETENTION_DAYS,
  closedCompanyAuditCutoff,
  erasedBy,
  purgeCutoff,
  purgeDueAt,
} from "./retention";

/**
 * Deleting one person's account, in two steps (the owner's decision,
 * 6 Nov 2026; ACCOUNT-DELETION-RUNBOOK.md):
 *
 * 1. closeAccount — when Flowacord acts on the person's request. At once:
 *    - status DELETED: every web and app request is refused from now on
 *      (lib/auth/session.ts, lib/auth/api-auth.ts need status ACTIVE), and
 *      no invitation can bring the account back (lib/invites/accept.ts);
 *    - the Supabase sign-in is banned and its sessions ended, so the email
 *      and password can never sign in again;
 *    - every membership ends as "has left" (unlinked from the company:
 *      approvals released, invitations revoked, department headship
 *      cleared), route tracking switched off;
 *    - push tokens deleted, so the phone gets nothing more;
 *    - the mobile number is freed at once (users.phone cleared, so another
 *      account can use it; mobile-number spec §6.8) and any pending number
 *      change is cancelled.
 *    The rest is kept, unlinked, for about three months.
 *
 * 2. purgeClosedAccounts — the scheduled job (/api/cron/account-purge, twice
 *    a week). For each account closed ERASE_FROM_DAYS or more ago (so it is
 *    gone within the published ACCOUNT_RETENTION_DAYS, retention.ts):
 *    the Supabase sign-in deleted; personal rows and all route tracking
 *    deleted; the profile photo file deleted; the login anonymised
 *    ("Deleted user"). Work records stay with the company; consent records,
 *    data requests and security logs are kept, as published. It also
 *    removes a deleted company's security logs once they are a year old.
 *    The numbers in its number-change history (requests and their audit
 *    rows) are cut down to the masked form.
 */

type Db = ReturnType<typeof getDb>;

/** Who is carrying out the closing: a Flowacord platform admin. */
export interface ClosingActor {
  userId: string;
  displayName: string;
}

export type CloseResult =
  | { ok: true; alreadyClosed: boolean; purgeAfter: Date; signInBlocked: boolean; message: string }
  | { ok: false; error: string; stops?: string[] };

/** Banned for ~100 years: Supabase has no "forever"; the purge deletes the sign-in long before. */
const BAN_FOR_GOOD = "876000h";

/** Block the sign-in and end its sessions. False when Supabase could not be reached. */
async function blockSignIn(authUserId: string | null): Promise<boolean> {
  if (!authUserId) return true;
  const admin = getSupabaseAdmin();
  if (!admin) return false;
  try {
    const { error } = await admin.auth.admin.updateUserById(authUserId, { ban_duration: BAN_FOR_GOOD });
    if (error && !/not.?found/i.test(error.message)) return false;
  } catch {
    return false;
  }
  await endSessions(authUserId);
  return true;
}

function fmt(d: Date): string {
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
}

/** The answer the person sees on their request, and gets by email. */
export function closingAnswer(closedAt: Date): string {
  return [
    `Your FlowHRMS account was closed on ${fmt(closedAt)}. Nobody can sign in to it any more, on the app or the website, and you will get no more notifications.`,
    `The data linked to it is kept for about three months, unlinked from your company, and erased by ${fmt(erasedBy(closedAt))} (within ${ACCOUNT_RETENTION_DAYS} days of closing): your sign-in, your profile (name, email, mobile number, photo, blood group), your notifications and your route tracking.`,
    "Kept, as published at hrms.flowacord.com/delete-account: work records your employer must keep by law (attendance, leave, pay, documents), shown under \"Deleted user\"; the record of your consent and of this request; security logs (at least one year); tax invoices.",
  ].join("\n\n");
}

/**
 * Close one account (step 1). Refuses while the dry-run plan has a STOP —
 * the only owner of a company, a platform admin. Running it again on a
 * closed account only blocks the sign-in again (for when Supabase could not
 * be reached the first time).
 */
export async function closeAccount(input: {
  userId: string;
  /** The deletion request being answered, if there is one. */
  requestId?: string;
  actor: ClosingActor;
  now?: Date;
}): Promise<CloseResult> {
  const db = getDb();
  const now = input.now ?? new Date();

  let snap;
  try {
    snap = await db.$transaction((tx) => readPersonSnapshot(tx, { userId: input.userId }));
  } catch {
    return { ok: false, error: "That account no longer exists." };
  }

  if (snap.user.status === "DELETED" && snap.user.closedAt) {
    if (snap.user.purgedAt) return { ok: false, error: "This account has already been erased." };
    const signInBlocked = await blockSignIn(snap.user.authUserId);
    return {
      ok: true,
      alreadyClosed: true,
      purgeAfter: purgeDueAt(snap.user.closedAt),
      signInBlocked,
      message: signInBlocked
        ? "Already closed. Its sign-in is blocked."
        : "Already closed, but Supabase could not be reached to block the sign-in. Try again.",
    };
  }

  const plan = buildDeletionPlan(snap);
  if (plan.stops.length > 0) {
    return { ok: false, error: "This account can't be closed yet.", stops: plan.stops };
  }

  const answer = closingAnswer(now);
  await db.$transaction(async (tx) => {
    // Only from a live status, so two clicks can't close it twice.
    const closed = await tx.user.updateMany({
      where: { id: input.userId, status: { not: "DELETED" } },
      data: { status: "DELETED", closedAt: now },
    });
    if (closed.count === 0) throw new Error("ALREADY_CLOSED");

    const memberships = await tx.tenantMembership.findMany({
      where: { userId: input.userId },
      select: { id: true, tenantId: true, status: true },
    });
    for (const m of memberships) {
      if (m.status !== "DEACTIVATED") {
        const headOf = await tx.department.findMany({
          where: { headId: m.id },
          select: { id: true, name: true, isActive: true },
        });
        await applyLeaving(tx, {
          tenantId: m.tenantId,
          membershipId: m.id,
          userId: input.userId,
          status: "DEACTIVATED",
          headOf,
        });
      }
      await tx.tenantMembership.update({
        where: { id: m.id },
        data: { status: "DEACTIVATED", routeTracking: false },
      });
    }

    // Free the number now (§6.8). The account is DELETED by the update above,
    // which is what lets users_phone_required accept a null phone; the lock
    // trigger needs the allowance. Nothing is kept of the number but its
    // masked form in the closing audit event.
    const held = (await tx.user.findUnique({ where: { id: input.userId }, select: { phone: true } }))?.phone ?? null;
    if (held) {
      await withMobileChangeAllowance(tx, "closing", () =>
        tx.user.update({ where: { id: input.userId }, data: { phone: null, phoneVerifiedAt: null } }),
      );
    }
    // After the memberships above (applyLeaving may already have cancelled
    // it; this is then a no-op, and covers a person with no live membership).
    await cancelOpenMobileChangeFor(input.userId, tx, "The account was closed.");

    // The phone gets nothing more (their pending pushes go with the tokens).
    await tx.pushDevice.deleteMany({ where: { userId: input.userId } });

    // Answer the request(s) to delete this account.
    const open = await tx.dataRequest.findMany({
      where: { userId: input.userId, status: { in: ["OPEN", "IN_PROGRESS"] } },
    });
    const answering = open.filter(
      (r) => r.id === input.requestId || isAccountDeletionRequest(r) || r.type === "WITHDRAWAL",
    );
    for (const r of answering) {
      await tx.dataRequest.update({
        where: { id: r.id },
        data: { status: "RESOLVED", response: answer, handledById: input.actor.userId, handledAt: now },
      });
    }

    await tx.auditEvent.create({
      data: {
        tenantId: null,
        actorType: "PLATFORM",
        actorUserId: input.actor.userId,
        action: "account.closed",
        entityType: "user",
        entityId: input.userId,
        metadata: {
          requestIds: answering.map((r) => r.id),
          companies: snap.memberships.map((m) => ({ id: m.tenantId, name: m.tenantName })),
          erasedBy: erasedBy(now).toISOString(),
          phoneReleased: held !== null,
          ...(held ? { phone: maskMobile(held) } : {}),
        },
      },
    });
    for (const m of memberships) {
      await tx.auditEvent.create({
        data: {
          tenantId: m.tenantId,
          actorType: "PLATFORM",
          actorUserId: input.actor.userId,
          action: "member.account_deleted",
          entityType: "membership",
          entityId: m.id,
          metadata: { erasedBy: erasedBy(now).toISOString() },
        },
      });
    }
  }).catch((err: unknown) => {
    if (err instanceof Error && err.message === "ALREADY_CLOSED") return;
    throw err;
  });

  const signInBlocked = await blockSignIn(snap.user.authUserId);

  // Confirm it to the person, as /delete-account promises.
  const to = (await db.user.findUnique({ where: { id: input.userId }, select: { email: true } }))?.email;
  if (to && emailConfigured()) {
    await sendMail({
      to,
      subject: "Your FlowHRMS account has been closed",
      text: answer,
      html: answer
        .split("\n\n")
        .map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`)
        .join(""),
    }).catch((err: unknown) => {
      console.error("[ACCOUNT_CLOSED_EMAIL]", err instanceof Error ? err.message : err);
    });
  }

  return {
    ok: true,
    alreadyClosed: false,
    purgeAfter: purgeDueAt(now),
    signInBlocked,
    message: signInBlocked
      ? `Account closed. Its data is erased by ${fmt(erasedBy(now))}.`
      : "Account closed (nobody can use it), but Supabase could not be reached to block the sign-in. Press Close account again.",
  };
}

// ------------------------------------------------------------------ purge

type Tx = Prisma.TransactionClient;

/**
 * Erasing: the numbers in the person's number-change history are cut down to
 * the masked form (+91 XXXXXXXX45), in the requests and in their
 * user.mobile_change* audit rows (before/after and any number typed into a
 * reason or note). The reasons, dates and who asked and decided stay.
 * Re-running changes nothing: masked text holds no number to mask.
 */
async function maskNumberHistory(tx: Tx, userId: string): Promise<void> {
  const requests = await tx.mobileChangeRequest.findMany({
    where: { userId },
    select: { id: true, oldPhone: true, newPhone: true, reason: true, decisionNote: true },
  });
  for (const r of requests) {
    await tx.mobileChangeRequest.update({
      where: { id: r.id },
      data: {
        oldPhone: maskStoredPhone(r.oldPhone),
        newPhone: maskStoredPhone(r.newPhone),
        reason: maskPhonesInText(r.reason),
        ...(r.decisionNote !== null ? { decisionNote: maskPhonesInText(r.decisionNote) } : {}),
      },
    });
  }

  const rows = await tx.auditEvent.findMany({
    where: { entityType: "user", entityId: userId, action: { startsWith: "user.mobile_change" } },
    select: { id: true, before: true, after: true, metadata: true },
  });
  for (const row of rows) {
    const data: Record<string, Prisma.InputJsonValue> = {};
    for (const key of ["before", "after", "metadata"] as const) {
      if (row[key] !== null && row[key] !== undefined) data[key] = maskAuditPhones(row[key]) as Prisma.InputJsonValue;
    }
    await tx.auditEvent.update({ where: { id: row.id }, data });
  }
}

export interface PurgeReport {
  dryRun: boolean;
  /** Accounts closed long enough ago to be erased now. */
  due: number;
  purged: number;
  /** Left for the next run (Supabase unreachable, a database error). */
  failed: number;
  /** Profile photo files deleted / not deleted (left for the orphaned-file sweep). */
  filesDeleted: number;
  filesLeft: number;
  /** A deleted company's security logs, over a year old, removed. */
  closedCompanyAuditEventsRemoved: number;
}

/**
 * Step 2, run by the scheduled job. `dryRun` counts what is due and
 * changes nothing. At most `limit` accounts per run; the rest wait for the
 * next run. Each account is erased on its own, so one failure doesn't stop
 * the others, and an account is marked purged only once everything for it
 * has gone.
 */
export async function purgeClosedAccounts(input: {
  now?: Date;
  limit?: number;
  dryRun?: boolean;
  db?: Db;
} = {}): Promise<PurgeReport> {
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const dryRun = input.dryRun ?? false;

  const dueUsers = await db.user.findMany({
    where: { status: "DELETED", purgedAt: null, closedAt: { not: null, lte: purgeCutoff(now) } },
    orderBy: { closedAt: "asc" },
    take: input.limit ?? 25,
    select: { id: true },
  });
  const auditCutoff = closedCompanyAuditCutoff(now);

  const report: PurgeReport = {
    dryRun,
    due: dueUsers.length,
    purged: 0,
    failed: 0,
    filesDeleted: 0,
    filesLeft: 0,
    closedCompanyAuditEventsRemoved: 0,
  };

  if (dryRun) {
    const rows = await db.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM audit_events
      WHERE "tenantId" IS NULL AND metadata ? 'closedCompany' AND "createdAt" < ${auditCutoff}`;
    report.closedCompanyAuditEventsRemoved = Number(rows[0]?.n ?? 0);
    return report;
  }

  const admin = getSupabaseAdmin();
  for (const { id } of dueUsers) {
    try {
      const snap = await db.$transaction((tx) => readPersonSnapshot(tx, { userId: id }));

      // The sign-in first: if Supabase can't be reached, nothing is erased
      // and the account is tried again next run.
      if (snap.user.authUserId) {
        if (!admin) throw new Error("SUPABASE_UNCONFIGURED");
        const { error } = await admin.auth.admin.deleteUser(snap.user.authUserId);
        if (error && !/not.?found/i.test(error.message)) throw new Error("AUTH_DELETE_FAILED");
      }

      // Profile photos, only when verified to be this membership's own.
      for (const m of snap.memberships) {
        for (const f of m.files) {
          if (f.kind !== "profile photo") continue;
          if (!f.verified) {
            report.filesLeft += 1;
            continue;
          }
          const result = await removeStoredFile(f.path, f.bucket);
          if (result === "deleted" || result === "not_found") report.filesDeleted += 1;
          else report.filesLeft += 1;
        }
      }

      const membershipIds = snap.memberships.map((m) => m.id);
      const user = await db.user.findUnique({ where: { id }, select: { email: true, phone: true } });
      const targets = [user?.email, user?.phone].filter((x): x is string => Boolean(x));

      await db.$transaction(async (tx) => {
        await tx.pushDevice.deleteMany({ where: { userId: id } });
        await tx.notification.deleteMany({ where: { userId: id } });
        await tx.userFeatureException.deleteMany({ where: { userId: id } });
        await tx.emailVerification.deleteMany({ where: { userId: id } });
        await tx.identityProvisioningOperation.deleteMany({ where: { userId: id } });
        if (targets.length > 0) {
          await tx.signupVerification.deleteMany({
            where: { OR: targets.map((t) => ({ target: { equals: t, mode: "insensitive" as const } })) },
          });
        }
        if (membershipIds.length > 0) {
          const mine = { membershipId: { in: membershipIds } };
          await tx.routePoint.deleteMany({ where: mine });
          await tx.routeStep.deleteMany({ where: mine });
          await tx.routeSignal.deleteMany({ where: mine });
          await tx.routeDay.deleteMany({ where: mine });
          await tx.tenantMembership.updateMany({
            where: { id: { in: membershipIds } },
            data: { photoPath: null, bloodGroup: null, fieldVehicleKey: null, routeTracking: false },
          });
        }
        await withMobileChangeAllowance(tx, "purge", () =>
          tx.user.update({
            where: { id },
            data: {
              displayName: "Deleted user",
              email: null,
              phone: null,
              phoneVerifiedAt: null,
              authUserId: null,
              purgedAt: now,
            },
          }),
        );
        await maskNumberHistory(tx, id);
        await tx.auditEvent.create({
          data: {
            tenantId: null,
            actorType: "SYSTEM",
            action: "account.purged",
            entityType: "user",
            entityId: id,
            metadata: { closedAt: snap.user.closedAt?.toISOString() ?? null, memberships: membershipIds.length },
          },
        });
      });
      report.purged += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[ACCOUNT_PURGE]", id, err instanceof Error ? err.message : "failed");
    }
  }

  // A deleted company's security logs (lib/platform/purge.ts detaches
  // them), once the published year is up.
  report.closedCompanyAuditEventsRemoved = await db.$executeRaw`
    DELETE FROM audit_events
    WHERE "tenantId" IS NULL AND metadata ? 'closedCompany' AND "createdAt" < ${auditCutoff}`;

  return report;
}
