import "server-only";

import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { headers } from "next/headers";
import { NextRequest, after } from "next/server";
import { newPassword, parseSignInIdentifier } from "@flowhrms/validation";
import { getDb } from "@/lib/db";
import { recordAuditEvent, recordSystemAuditEvent } from "@/lib/audit";
import { checkAccess } from "@/lib/authz/guard";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { privilegeRank } from "@/lib/catalog";
import { ROLE_RANK_SELECT, roleAboveActor, rankOfRole, sessionRankFn, type RankFn } from "@/lib/roles/rank";
import { endSessions } from "@/lib/employees/leaving";
import { sendMail } from "@/lib/email/send";
import { passwordChangedEmail, passwordResetLinkEmail } from "@/lib/email/templates";
import { appOrigin } from "@/lib/invites/deliver";
import { generateInviteToken, hashInviteToken, inviteTokenMatches } from "@/lib/invites/token";
import { whatsappResetUrl } from "@/lib/invites/whatsapp";
import { checkRateLimit } from "@/lib/security/rate-limiter";
import { resetTemplateId, sendOtpSms, smsResetConfigured } from "@/lib/sms/msg91";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { showMobileButton } from "@/lib/users/mobile-reveal";
import type { AppSession } from "@/lib/auth/types";
import { isHiddenSignInAddress, signInKey } from "@/lib/auth/sign-in-identifier";

/**
 * Password reset, beyond the email link Supabase sends (that flow is
 * untouched). Two more ways, both ending in the same place: a new password
 * set through Supabase's admin API and the reset marked used in one step.
 *
 *  - An admin's one-time LINK (24 hours), sent on WhatsApp (and by email
 *    when the person has a real one).
 *  - A 6-digit SMS CODE the person asks for themselves. Built, switched off:
 *    it works only when SMS_RESET_ENABLED=on and the MSG91 settings exist.
 *
 * Neither a link token nor a code is stored: only a hash. Nothing here logs
 * a token, a code, a link or a number, and the audit never holds them.
 */

export const LINK_TTL_MS = 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_TRIES = 5;

const LINK_EXPIRED = "This link has expired or was already used." as const;
const CODE_WRONG = "Wrong or expired code." as const;
const SET_FAILED = "We couldn't set the password just now. Try again in a moment.";
const RATE_WINDOW_SECONDS = 15 * 60;

class SetPasswordFailed extends Error {}

const COMPANY_WIDE = new Set(["OWNER", "SUPER_ADMIN", "ADMIN", "HR"]);

/**
 * Who may send someone a reset link: Owner, Super Admin, Admin and HR; never
 * for themselves, and never for someone with more access than they have
 * (the same rule as changing someone's email). Null means allowed.
 */
export function adminResetRefusal(input: {
  actorUserId: string;
  targetUserId: string;
  actorRoleKey: string;
  targetRoleKey: string;
  /** Real ranks, custom roles included (lib/roles/rank.ts); built-ins only when left out. */
  rank?: RankFn;
  /** The actor's permissions, for "can't manage someone holding what you lack" on custom roles. */
  actorPermissions?: ReadonlySet<string>;
}): string | null {
  if (!COMPANY_WIDE.has(input.actorRoleKey)) return "You can't send a password reset link.";
  if (input.actorUserId === input.targetUserId) {
    return "Use “Forgot password” on the sign-in page to reset your own password.";
  }
  const rank = input.rank ?? privilegeRank;
  if (rank(input.targetRoleKey) > rank(input.actorRoleKey)) {
    return "You can't reset the password of someone with more access than you.";
  }
  if (
    input.rank &&
    input.actorPermissions &&
    roleAboveActor(input.rank, { roleKey: input.actorRoleKey, permissions: input.actorPermissions }, input.targetRoleKey) === "PERMISSIONS"
  ) {
    return "You can't reset the password of someone who has permissions you don't have.";
  }
  return null;
}

/** SMS_RESET_ENABLED=on and the MSG91 key and a template are set. */
export function smsResetEnabled(): boolean {
  return process.env.SMS_RESET_ENABLED === "on" && smsResetConfigured();
}

// ----------------------------------------------------------------- helpers

/** checkRateLimit reads the caller's address from a request; a server action has none, so one is made from its headers. */
async function requestFromHeaders(): Promise<NextRequest> {
  return new NextRequest("http://localhost/reset", { headers: new Headers(await headers()) });
}

function passwordProblem(password: unknown): string | null {
  const parsed = newPassword.safeParse(password);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Choose a different password.");
}

/** A code is hashed together with the person, so equal codes of two people differ and a row says nothing alone. */
export function smsCodeHash(userId: string, code: string): string {
  return createHash("sha256").update(`sms-reset:${userId}:${code}`, "utf8").digest("hex");
}

function hashesMatch(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Written to the company's own log: the person's first company, or no company for someone in none. */
async function tenantOf(userId: string): Promise<string | null> {
  const m = await getDb().tenantMembership.findFirst({
    where: { userId, status: { not: "SUPPORT" } },
    select: { tenantId: true },
  });
  return (m as { tenantId?: string } | null)?.tenantId ?? null;
}

/**
 * Set the password. The reset is marked used
 * BEFORE the password is set, by a conditional update, so two submits at once
 * cannot both win; it is freed again only if the password could not be set.
 */
async function claimAndSetPassword(
  resetId: string,
  authUserId: string,
  password: string,
): Promise<boolean> {
  const db = getDb();
  const now = new Date();
  const claimed = await db.passwordReset.updateMany({
    where: { id: resetId, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (claimed.count !== 1) return false;

  const admin = getSupabaseAdmin();
  let failed = !admin;
  if (admin) {
    try {
      const res = await admin.auth.admin.updateUserById(authUserId, { password });
      failed = Boolean(res.error);
    } catch {
      failed = true;
    }
  }
  if (failed) {
    await db.passwordReset.updateMany({ where: { id: resetId }, data: { usedAt: null } });
    throw new SetPasswordFailed();
  }
  // Sign them out everywhere else (lib/employees/leaving.ts).
  await endSessions(authUserId);
  return true;
}

// ----------------------------------------------------------- admin's link

export const RESET_REFUSED = "You can't send a password reset link for this person.";
export const RESET_NOT_JOINED =
  "They haven't joined yet, so there is no password to reset. Send them their invitation instead.";

/**
 * The ONE gate for "Reset password", used by the employee page (to draw the
 * button) and by the action (on the press). Null means allowed.
 *
 * The password is one Supabase login shared by every company the person
 * belongs to, so the rank rule looks at ALL their memberships, not just this
 * company's, and a Flowacord platform admin can never be reset this way.
 */
export async function resetPasswordRefusal(
  session: AppSession,
  member: {
    id: string;
    userId: string;
    status: string;
    role: { key: string };
    user: { phone: string | null; authUserId: string | null; status: string; isPlatformAdmin: boolean };
  },
  scope: "all" | ReadonlySet<string>,
  /**
   * What a caller that has already loaded these for a whole list (the phone
   * app's employees list) passes in: the rule is the same, only the queries
   * are skipped. `rank` ranks roles of this company (lib/roles/rank.ts);
   * `allRoleRanks` is the person's rank in every company (non-SUPPORT
   * memberships), each worked out in that company (rankOfRole).
   */
  preloaded?: { rank?: RankFn; allRoleRanks?: readonly number[] },
): Promise<string | null> {
  if (session.support || session.source === "support") return RESET_REFUSED;
  if (!session.permissions.has("employees.manage")) return RESET_REFUSED;
  if (!["ACTIVE", "INVITED", "SUSPENDED"].includes(member.status)) return RESET_REFUSED;
  if (member.user.isPlatformAdmin) return RESET_REFUSED;

  const rank = preloaded?.rank ?? (await sessionRankFn(session));
  const refusal = adminResetRefusal({
    actorUserId: session.user.id,
    targetUserId: member.userId,
    actorRoleKey: session.membership.roleKey,
    targetRoleKey: member.role.key,
    rank,
    actorPermissions: session.permissions,
  });
  if (refusal) return refusal;

  // Anyone who holds more access than the actor in any company at all.
  const theirRanks =
    preloaded?.allRoleRanks ??
    (
      await getDb().tenantMembership.findMany({
        where: { userId: member.userId, status: { not: "SUPPORT" } },
        select: { role: { select: ROLE_RANK_SELECT } },
      })
    ).map((m: { role: Parameters<typeof rankOfRole>[0] }) => rankOfRole(m.role));
  const actorRank = rank(session.membership.roleKey);
  if (theirRanks.some((r) => r > actorRank)) return RESET_REFUSED;

  const mayHaveNumber = showMobileButton({
    session,
    targetUserId: member.userId,
    hasPhone: Boolean(member.user.phone),
    screen: "employee",
    sameCompany: true,
    inReportingLine: scope === "all" || scope.has(member.id),
  });
  if (!mayHaveNumber) return RESET_REFUSED;

  // An invited person has never chosen a password, and a reset link would
  // let them in without accepting the invitation (and its consents). Their
  // invitation is the way to set one.
  if (member.status === "INVITED") return RESET_NOT_JOINED;

  if (!member.user.authUserId || member.user.status === "DELETED") {
    return "They haven't set up their sign-in yet. Send them their invitation instead.";
  }
  return null;
}

export type AdminResetResult =
  | { ok: true; whatsappUrl: string; emailed: boolean }
  | { ok: false; error: string };

/**
 * "Reset password" on the employee page: a one-time link for the person,
 * valid 24 hours, opened in WhatsApp (and emailed when they have a real
 * email). Only for someone who passes the rank rule AND may see the person's
 * number (the Show button's rule), because the wa.me address carries it.
 * Older unused links of theirs stop working. Audited without the link.
 */
export async function createAdminResetLinkAction(membershipId: string): Promise<AdminResetResult> {
  const { session, decision } = await checkAccess({ module: "EMPLOYEES", permission: "employees.manage" });
  if (!decision.allowed) return { ok: false, error: decision.message ?? "You don't have access to this." };
  return createAdminResetLink(session, membershipId);
}

/**
 * The same, for a session the caller has already checked for the Employees
 * module and employees.manage: the web through createAdminResetLinkAction
 * above, the phone app through POST /api/v1/employees/[membershipId]/reset-password
 * (resolveApiAuth applies the same module and permission gate).
 */
export async function createAdminResetLink(session: AppSession, membershipId: string): Promise<AdminResetResult> {
  const db = getDb();
  const member = await db.tenantMembership.findFirst({
    where: { id: String(membershipId), tenantId: session.tenant.id, status: { not: "SUPPORT" } },
    include: { user: true, role: true },
  });
  if (!member) return { ok: false, error: "That employee is no longer available." };

  const refusal = await resetPasswordRefusal(session, member, await loadRecordScope(session));
  if (refusal) return { ok: false, error: refusal };
  if (!whatsappResetUrl(member.user.phone, "x")) {
    return { ok: false, error: "Their mobile number can't be used for WhatsApp." };
  }

  const now = new Date();
  const token = generateInviteToken();
  const expiresAt = new Date(now.getTime() + LINK_TTL_MS);
  const created = await db.$transaction(async (tx) => {
    // Older unused links stop working the moment a new one is made.
    await tx.passwordReset.updateMany({
      where: { userId: member.userId, kind: "LINK", usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    return tx.passwordReset.create({
      data: {
        userId: member.userId,
        kind: "LINK",
        tokenHash: hashInviteToken(token),
        expiresAt,
        createdById: session.user.id,
      },
    });
  });

  const link = `${await appOrigin()}/reset?t=${encodeURIComponent(token)}`;
  const whatsappUrl = whatsappResetUrl(member.user.phone, link)!;

  let emailed = false;
  const email = member.user.email;
  if (email && !isHiddenSignInAddress(email)) {
    try {
      const body = passwordResetLinkEmail({
        name: member.user.displayName,
        url: link,
        expiresAt,
        timeZone: session.tenant.timezone,
      });
      emailed = (await sendMail({ to: email, ...body })).sent;
    } catch {
      emailed = false;
    }
  }

  // The membership, the reset row and whether it was emailed: never the link, token or number.
  await recordAuditEvent(session, {
    action: "user.password_reset_link_created",
    entityType: "user",
    entityId: member.userId,
    metadata: { membershipId: member.id, resetId: created.id, emailed },
  });
  return { ok: true, whatsappUrl, emailed };
}

// ----------------------------------------------------------- finish a link

export type ResetResult = { ok: true } | { ok: false; error: string };

/** The person opened their link and chose a password. Single use, whoever opens it first. */
export async function completeResetAction(input: { token: string; password: string }): Promise<ResetResult> {
  const token = typeof input?.token === "string" ? input.token.trim() : "";
  const problem = passwordProblem(input?.password);
  if (problem) return { ok: false, error: problem };
  if (!token || token.length > 200) return { ok: false, error: LINK_EXPIRED };

  const db = getDb();
  const reset = await db.passwordReset.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    select: { id: true, userId: true, kind: true, tokenHash: true, usedAt: true, expiresAt: true },
  });
  if (
    !reset ||
    reset.kind !== "LINK" ||
    reset.usedAt ||
    reset.expiresAt.getTime() <= Date.now() ||
    !inviteTokenMatches(token, reset.tokenHash)
  ) {
    return { ok: false, error: LINK_EXPIRED };
  }

  const user = await db.user.findUnique({
    where: { id: reset.userId },
    select: { id: true, authUserId: true, status: true },
  });
  if (!user?.authUserId || user.status === "DELETED") return { ok: false, error: LINK_EXPIRED };

  try {
    if (!(await claimAndSetPassword(reset.id, user.authUserId, input.password))) {
      return { ok: false, error: LINK_EXPIRED };
    }
  } catch {
    // Always this text: what Supabase said is never passed on.
    return { ok: false, error: SET_FAILED };
  }
  await recordSystemAuditEvent(await tenantOf(user.id), {
    action: "user.password_reset_by_link",
    entityType: "user",
    entityId: user.id,
    metadata: { resetId: reset.id },
  });
  await tellPasswordChanged(user.id);
  return { ok: true };
}

/** The usual "your password changed" email, only to a real address; best effort. */
async function tellPasswordChanged(userId: string): Promise<void> {
  try {
    const u = await getDb().user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, displayName: true },
    });
    if (!u?.email || isHiddenSignInAddress(u.email)) return;
    const m = await getDb().tenantMembership.findFirst({
      where: { userId, status: { not: "SUPPORT" } },
      select: { tenant: { select: { timezone: true } } },
    });
    await sendMail({
      to: u.email,
      ...passwordChangedEmail({
        name: u.displayName,
        at: new Date(),
        timeZone: m?.tenant?.timezone ?? "Asia/Kolkata",
        signedOutOthers: false,
      }),
    });
  } catch {
    // The password is changed either way.
  }
}

// ------------------------------------------------------------- SMS code

/**
 * Ask for a code by SMS. The reply is the same whether or not the number
 * belongs to anyone (and whether or not the caller is over the limit):
 *  - SMS off: `ask-admin` for everyone;
 *  - SMS on: `code` for everyone, the SMS going only to a real number.
 * A rate-limited or unknown request does the same checks and sends nothing.
 */
export async function requestSmsResetAction(
  identifier: string,
): Promise<{ ok: true; next: "code" | "ask-admin" }> {
  if (!smsResetEnabled()) return { ok: true, next: "ask-admin" };

  const typed = typeof identifier === "string" ? identifier.trim() : "";
  const req = await requestFromHeaders();
  const [perIdentifier, perIp] = await Promise.all([
    checkRateLimit(req, {
      action: "password-reset-sms:account",
      identifier: signInKey(typed),
      maxRequests: 3,
      windowSeconds: RATE_WINDOW_SECONDS,
    }),
    checkRateLimit(req, { action: "password-reset-sms:ip", maxRequests: 10, windowSeconds: RATE_WINDOW_SECONDS }),
  ]);
  const limited = !perIdentifier.allowed || !perIp.allowed;

  const parsed = parseSignInIdentifier(typed);
  const db = getDb();
  const user =
    parsed.kind === "mobile"
      ? await db.user.findFirst({
          where: { phone: parsed.phone, status: { not: "DELETED" }, authUserId: { not: null } },
          select: { id: true, phone: true },
        })
      : null;

  // The same code, hash and (for no one) the same shape of work either way.
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const hash = smsCodeHash(user?.id ?? "nobody", code);

  if (user?.phone && !limited) {
    const phone = user.phone;
    const userId = user.id;
    // After the reply, so a registered number answers as fast as an unknown one.
    after(async () => {
      try {
        const now = new Date();
        // A new code replaces any earlier one.
        await db.passwordReset.updateMany({
          where: { userId, kind: "SMS_CODE", usedAt: null },
          data: { usedAt: now },
        });
        await db.passwordReset.create({
          data: { userId, kind: "SMS_CODE", tokenHash: hash, expiresAt: new Date(now.getTime() + CODE_TTL_MS) },
        });
        await sendOtpSms(phone.slice(3), code, { templateId: resetTemplateId() });
      } catch {
        // Nothing to tell the caller: the reply has gone and must not differ.
      }
    });
  }
  return { ok: true, next: "code" };
}

/** The code and a new password. 10 minutes, 5 tries, then the code is burnt. */
export async function completeSmsResetAction(input: {
  identifier: string;
  code: string;
  password: string;
}): Promise<ResetResult> {
  const WRONG = { ok: false, error: CODE_WRONG } as const;
  const problem = passwordProblem(input?.password);
  if (problem) return { ok: false, error: problem };
  if (!smsResetEnabled()) return WRONG;

  const code = typeof input?.code === "string" ? input.code.trim() : "";
  const parsed = parseSignInIdentifier(typeof input?.identifier === "string" ? input.identifier.trim() : "");
  const db = getDb();
  const user =
    parsed.kind === "mobile"
      ? await db.user.findFirst({
          where: { phone: parsed.phone, status: { not: "DELETED" }, authUserId: { not: null } },
          select: { id: true, authUserId: true },
        })
      : null;

  const now = new Date();
  const reset = user
    ? await db.passwordReset.findFirst({
        where: { userId: user.id, kind: "SMS_CODE", usedAt: null, expiresAt: { gt: now } },
        orderBy: { createdAt: "desc" },
        select: { id: true, tokenHash: true },
      })
    : null;

  // Compare either way, so a missing person or code costs the same as a wrong one.
  const submitted = smsCodeHash(user?.id ?? "nobody", /^\d{6}$/.test(code) ? code : "000000");
  const matches = hashesMatch(submitted, reset?.tokenHash ?? smsCodeHash("nobody", "------")) && /^\d{6}$/.test(code);
  if (!user?.authUserId || !reset) return WRONG;

  // Every try is counted first; a code already at its limit is dead.
  const counted = await db.passwordReset.updateMany({
    where: { id: reset.id, usedAt: null, attempts: { lt: CODE_MAX_TRIES } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) return WRONG;

  if (!matches) {
    // The last allowed try just failed: burn it.
    await db.passwordReset.updateMany({
      where: { id: reset.id, usedAt: null, attempts: { gte: CODE_MAX_TRIES } },
      data: { usedAt: now },
    });
    return WRONG;
  }

  try {
    if (!(await claimAndSetPassword(reset.id, user.authUserId, input.password))) return WRONG;
  } catch {
    // Always this text: what Supabase said is never passed on.
    return { ok: false, error: SET_FAILED };
  }
  await recordSystemAuditEvent(await tenantOf(user.id), {
    action: "user.password_reset_by_sms",
    entityType: "user",
    entityId: user.id,
    metadata: { resetId: reset.id },
  });
  return { ok: true };
}
