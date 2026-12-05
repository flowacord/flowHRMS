import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest } from "next/server";
import { email as emailSchema } from "@flowhrms/validation";
import { getDb } from "@/lib/db";
import { recordAuditEvent, recordSystemAuditEvent } from "@/lib/audit";
import { sendMail } from "@/lib/email/send";
import { emailConfirmationEmail } from "@/lib/email/templates";
import { appOrigin } from "@/lib/invites/deliver";
import { checkRateLimit } from "@/lib/security/rate-limiter";
import { logFailure } from "@/lib/security/log-failure";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { HIDDEN_SIGN_IN_SUFFIX, hiddenSignInAddress, isHiddenSignInAddress } from "@/lib/auth/sign-in-identifier";
import type { AppSession } from "@/lib/auth/types";

/**
 * A person who joined with only a mobile number has a hidden sign-in address.
 * They can add a real email themselves: they type it, we send a link to it,
 * and only when they open that link does it become their email and a sign-in
 * option (users.email and the Supabase sign-in account, together).
 *
 * The link carries a signed, expiring token instead of a stored row (no
 * migration): HMAC-SHA256 over the person, the email and the expiry, keyed
 * from the server's Supabase secret with a purpose label so it can sign
 * nothing else. Nothing here logs or audits a token or an email.
 */

export const EMAIL_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;
export const EMAIL_CONFIRM_LIMIT = { maxRequests: 5, windowSeconds: 60 * 60 } as const;
const PURPOSE = "email-confirm-v1";

export const EMAIL_NOT_ALLOWED = "You can't add an email to this account.";
export const EMAIL_HAS_ONE = "Your account already has an email.";
export const EMAIL_UNUSABLE = "That email can't be used. Try a different one.";
export const EMAIL_TOO_MANY = "Too many emails sent. Try again in an hour.";
export const EMAIL_SEND_FAILED = "We couldn't send the email just now. Try again in a moment.";
export const EMAIL_LINK_BAD = "This link has expired or isn't valid. Add your email again from your account.";
export const EMAIL_CONFIRM_FAILED = "We couldn't confirm your email just now. Try again in a moment.";

export type EmailRequestResult =
  | { ok: true }
  | { ok: false; code: "not-allowed" | "has-email" | "invalid" | "taken" | "limit" | "send"; error: string };

export type EmailConfirmResult = { ok: true } | { ok: false; error: string };

function secret(): string | null {
  return process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null;
}

function signature(payload: string): Buffer | null {
  const key = secret();
  if (!key) return null;
  const purposeKey = createHmac("sha256", key).update(PURPOSE).digest();
  return createHmac("sha256", purposeKey).update(payload).digest();
}

/** `<payload>.<signature>`, both base64url. Throws when the server has no secret. */
export function signEmailConfirmToken(input: { userId: string; email: string; now?: number }): string {
  const exp = (input.now ?? Date.now()) + EMAIL_CONFIRM_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ u: input.userId, e: input.email.trim().toLowerCase(), x: exp })).toString(
    "base64url",
  );
  const sig = signature(payload);
  if (!sig) throw new Error("no signing secret");
  return `${payload}.${sig.toString("base64url")}`;
}

/** The person and email in a valid, unexpired token; null for anything else. */
export function readEmailConfirmToken(token: string, now: number = Date.now()): { userId: string; email: string } | null {
  if (typeof token !== "string" || token.length === 0 || token.length > 1000) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, given] = parts;
  const expected = signature(payload);
  if (!expected) return null;
  const got = Buffer.from(given, "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; e?: unknown; x?: unknown };
    if (typeof data.u !== "string" || typeof data.e !== "string" || typeof data.x !== "number") return null;
    if (data.x <= now) return null;
    return { userId: data.u, email: data.e };
  } catch {
    return null;
  }
}

function hasNoRealEmail(email: string | null | undefined): boolean {
  return !email || isHiddenSignInAddress(email);
}

/** Another person already uses this email (any case). */
async function emailInUse(email: string, exceptUserId: string): Promise<boolean> {
  const other = await getDb().user.findFirst({
    where: { email: { equals: email, mode: "insensitive" }, id: { not: exceptUserId } },
    select: { id: true },
  });
  return Boolean(other);
}

/**
 * The signed-in person asks to add an email: checks, then mails the link.
 * Only for themselves, and only while their email is the hidden address.
 */
export async function requestEmailConfirmation(session: AppSession, rawEmail: string): Promise<EmailRequestResult> {
  if (session.source !== "supabase" || session.support) {
    return { ok: false, code: "not-allowed", error: EMAIL_NOT_ALLOWED };
  }
  const userId = session.user.id;

  const user = await getDb().user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, displayName: true, authUserId: true, status: true },
  });
  if (!user || user.status === "DELETED" || !user.authUserId) {
    return { ok: false, code: "not-allowed", error: EMAIL_NOT_ALLOWED };
  }
  if (!hasNoRealEmail(user.email)) return { ok: false, code: "has-email", error: EMAIL_HAS_ONE };

  const parsed = emailSchema.safeParse(rawEmail);
  if (!parsed.success) {
    return { ok: false, code: "invalid", error: parsed.error.issues[0]?.message ?? "Enter a valid email address." };
  }
  const email = parsed.data;
  if (isHiddenSignInAddress(email)) return { ok: false, code: "taken", error: EMAIL_UNUSABLE };

  // Limited per person: every ask looks the email up and sends mail. The
  // request only stands in for the limiter's (unused) caller address.
  const limit = await checkRateLimit(new NextRequest("http://localhost/account-email"), {
    action: "email-confirm:send",
    identifier: userId,
    ...EMAIL_CONFIRM_LIMIT,
  });
  if (!limit.allowed) return { ok: false, code: "limit", error: EMAIL_TOO_MANY };

  if (await emailInUse(email, userId)) return { ok: false, code: "taken", error: EMAIL_UNUSABLE };

  let sent = false;
  try {
    const expiresAt = new Date(Date.now() + EMAIL_CONFIRM_TTL_MS);
    const token = signEmailConfirmToken({ userId, email });
    const url = `${await appOrigin()}/confirm-email?t=${encodeURIComponent(token)}`;
    const body = emailConfirmationEmail({
      name: user.displayName,
      url,
      expiresAt,
      timeZone: session.tenant.timezone,
    });
    sent = (await sendMail({ to: email, ...body })).sent;
  } catch (err) {
    logFailure("[account email] send", err);
  }
  if (!sent) return { ok: false, code: "send", error: EMAIL_SEND_FAILED };

  // Who asked, never the email or the link.
  await recordAuditEvent(session, {
    action: "account.email_confirmation_sent",
    entityType: "user",
    entityId: userId,
  });
  return { ok: true };
}

/**
 * Opening the link (works signed out): the token is the credential. Every
 * reason for refusing gives the same words, so the page never says whether an
 * email or person exists.
 */
export async function confirmEmail(token: string): Promise<EmailConfirmResult> {
  const bad = { ok: false, error: EMAIL_LINK_BAD } as const;
  const claim = readEmailConfirmToken(token);
  if (!claim) return bad;

  const db = getDb();
  const user = await db.user.findUnique({
    where: { id: claim.userId },
    select: { id: true, email: true, authUserId: true, status: true },
  });
  // Only someone who can sign in: not suspended, deactivated or deleted.
  if (!user?.authUserId || user.status !== "ACTIVE") return bad;
  // Opened twice (or by a mail scanner first): already theirs.
  if (user.email && user.email.toLowerCase() === claim.email) return { ok: true };
  if (!hasNoRealEmail(user.email)) return bad;
  if (await emailInUse(claim.email, user.id)) return bad;

  const admin = getSupabaseAdmin();
  if (!admin) return { ok: false, error: EMAIL_CONFIRM_FAILED };

  try {
    const res = await admin.auth.admin.updateUserById(user.authUserId, { email: claim.email, email_confirm: true });
    if (res.error) {
      // The sign-in service already holds this address (a leftover account): the
      // same answer as for an address in use, not a "try again" that never works.
      if (/already|registered|exists/i.test(res.error.message ?? "")) return bad;
      return { ok: false, error: EMAIL_CONFIRM_FAILED };
    }
  } catch (err) {
    logFailure("[account email] auth update", err);
    return { ok: false, error: EMAIL_CONFIRM_FAILED };
  }

  // Only while the email is still the hidden one (and unique), so two links can't both land.
  let written = 0;
  try {
    written = (
      await db.user.updateMany({
        where: { id: user.id, OR: [{ email: null }, { email: { endsWith: HIDDEN_SIGN_IN_SUFFIX } }] },
        data: { email: claim.email },
      })
    ).count;
  } catch (err) {
    logFailure("[account email] write", err);
  }
  if (written !== 1) {
    // Put the sign-in address back so the two stay in step.
    try {
      await admin.auth.admin.updateUserById(user.authUserId, { email: hiddenSignInAddress(user.id), email_confirm: true });
    } catch (err) {
      logFailure("[account email] restore", err);
    }
    return bad;
  }

  const m = await db.tenantMembership.findFirst({
    where: { userId: user.id, status: { not: "SUPPORT" } },
    select: { tenantId: true },
  });
  await recordSystemAuditEvent((m as { tenantId?: string } | null)?.tenantId ?? null, {
    action: "account.email_added",
    entityType: "user",
    entityId: user.id,
    metadata: { via: "link" },
  });
  return { ok: true };
}
