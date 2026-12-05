import "server-only";

import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { maskMobile, parseSignInIdentifier } from "@flowhrms/validation";
import { getDb } from "@/lib/db";
import { checkRateLimit, type RateLimitResult } from "@/lib/security/rate-limiter";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * What Supabase signs people in with is an email and a password. People who
 * have no email (they join with a mobile number) get a made-up address that
 * only exists inside Supabase: their user id at a domain that can never
 * receive mail (".invalid" is reserved). They never see or type it.
 */
const HIDDEN_DOMAIN = "no-email.flowhrms.invalid";

/** What every hidden address ends with (for a database "ends with" check). */
export const HIDDEN_SIGN_IN_SUFFIX = `@${HIDDEN_DOMAIN}`;

/** The Supabase sign-in address for a person with no email. */
export function hiddenSignInAddress(userId: string): string {
  return `${userId}@${HIDDEN_DOMAIN}`;
}

/** Tried when nothing resolves, so a miss costs what a wrong password does. */
export const DUMMY_SIGN_IN_ADDRESS = hiddenSignInAddress("nobody");
/** Asked of Supabase admin when no user matches, so the call count never reveals one. */
const DUMMY_AUTH_USER_ID = "00000000-0000-4000-8000-000000000000";

export const SIGN_IN_WRONG = "Wrong email/mobile or password." as const;
export const SIGN_IN_TOO_MANY = "Too many attempts. Try again in a few minutes." as const;

export function isHiddenSignInAddress(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${HIDDEN_DOMAIN}`);
}

/**
 * What "Signed in as …" may show: the person's own email, never the hidden
 * sign-in address. With no real email, their masked mobile; with neither,
 * nothing. `authEmail` (the Supabase address) counts only when it is real,
 * e.g. before their FlowHRMS record exists.
 */
export function signedInLabel(input: {
  email: string | null | undefined;
  authEmail: string | null | undefined;
  phone: string | null | undefined;
}): string {
  for (const candidate of [input.email, input.authEmail]) {
    if (candidate && candidate.trim() && !isHiddenSignInAddress(candidate)) return candidate;
  }
  const masked = maskMobile(input.phone);
  return masked === "Not set" ? "" : masked;
}

/**
 * The address to hand Supabase for whatever the person typed, or null when
 * it leads to no sign-in.
 *
 * - an email: that email (trimmed, lower-cased). A hidden address typed as
 *   an email is refused: nobody is meant to sign in with one directly.
 * - an Indian mobile number: the user who has it (not a deleted one), and
 *   the address that user's Supabase sign-in really has, read from Supabase,
 *   so it works for people with a real email and for hidden-address people.
 * - anything else: null.
 */
export async function resolveSignInAddress(identifier: string): Promise<string | null> {
  const parsed = parseSignInIdentifier(identifier);
  if (parsed.kind === "email") {
    return isHiddenSignInAddress(parsed.email) ? null : parsed.email;
  }
  if (parsed.kind !== "mobile") return null;

  const user = await getDb().user.findFirst({
    where: { phone: parsed.phone, status: { not: "DELETED" } },
    select: { authUserId: true },
  });

  // The same admin call whether or not a user matched: an extra round trip
  // only for registered numbers would show which numbers are registered.
  const admin = getSupabaseAdmin();
  if (!admin) return null;
  const { data, error } = await admin.auth.admin.getUserById(user?.authUserId ?? DUMMY_AUTH_USER_ID);
  if (!user?.authUserId || error) return null;
  return data?.user?.email ?? null;
}

/** The rate-limit key: the normalised number or lower-cased email, so spelling it another way buys no guesses. */
export function signInKey(identifier: string): string {
  const parsed = parseSignInIdentifier(identifier);
  return parsed.kind === "mobile" ? parsed.phone : parsed.kind === "email" ? parsed.email : identifier.trim();
}

type SignInData = Awaited<ReturnType<SupabaseClient["auth"]["signInWithPassword"]>>["data"];

export type SignInAttempt =
  | { ok: true; data: SignInData }
  | { ok: false; error: typeof SIGN_IN_WRONG }
  | { ok: false; error: typeof SIGN_IN_TOO_MANY; limited: RateLimitResult };

const WINDOW_SECONDS = 10 * 60;
const SUPABASE_TIMEOUT_MS = 5000;
/** What the phone API tells the caller when Supabase itself is limiting or not answering. */
const SUPABASE_RETRY_SECONDS = 60;

/**
 * Every failed attempt takes at least this long, measured from its start.
 * Supabase runs its password hash only for addresses that exist, so without
 * a floor a registered number fails measurably slower than an unknown one.
 * Successes are not padded (they reveal the account anyway: you're in).
 * Mutable so tests can shrink it or drive it with fake timers.
 */
export const signInTiming = {
  failureFloorMs: 700,
  failureJitterMs: 100,
  random: Math.random,
};

async function padFailure(startedAt: number): Promise<void> {
  const target = signInTiming.failureFloorMs + Math.floor(signInTiming.random() * signInTiming.failureJitterMs);
  const wait = target - (Date.now() - startedAt);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

/** Supabase's own limiter (HTTP 429, "over_request_rate_limit"): says nothing about the account. */
function isSupabaseRateLimit(error: { status?: number; code?: string; message?: string }): boolean {
  return (
    error.status === 429 ||
    error.code === "over_request_rate_limit" ||
    /rate limit/i.test(error.message ?? "")
  );
}

class SignInTimeout extends Error {}

function supabaseBusy(): RateLimitResult {
  return {
    allowed: false,
    limit: 0,
    remaining: 0,
    resetAt: Math.floor(Date.now() / 1000) + SUPABASE_RETRY_SECONDS,
    retryAfter: SUPABASE_RETRY_SECONDS,
  };
}

/**
 * The one sign-in check, for the website and the phone API.
 *
 * Rate limits (10 per 10 minutes per identifier, 30 per 10 minutes per
 * address, separate buckets), then resolve the address, then Supabase's own
 * password check. Every failure is the same message and the same work: with
 * no address, Supabase is still asked with a dummy one, and every failure is
 * padded to the same floor (signInTiming). Supabase's own rate limit and a
 * Supabase that doesn't answer in 5 s are "too many attempts" — that says
 * nothing about the account. Nothing here logs the identifier. On success
 * the server Supabase client has set the session cookies (when the caller is
 * a server action or route with cookies).
 */
export async function attemptSignIn(
  identifier: string,
  password: string,
  req: NextRequest,
): Promise<SignInAttempt> {
  const startedAt = Date.now();
  const result = await checkCredentials(identifier, password, req);
  if (!result.ok) await padFailure(startedAt);
  return result;
}

async function checkCredentials(
  identifier: string,
  password: string,
  req: NextRequest,
): Promise<SignInAttempt> {
  const [perIdentifier, perIp] = await Promise.all([
    checkRateLimit(req, {
      action: "sign-in:account",
      identifier: signInKey(identifier),
      maxRequests: 10,
      windowSeconds: WINDOW_SECONDS,
    }),
    checkRateLimit(req, { action: "sign-in:ip", maxRequests: 30, windowSeconds: WINDOW_SECONDS }),
  ]);
  if (!perIdentifier.allowed || !perIp.allowed) {
    return { ok: false, error: SIGN_IN_TOO_MANY, limited: !perIdentifier.allowed ? perIdentifier : perIp };
  }

  let address: string | null = null;
  try {
    address = await resolveSignInAddress(identifier);
  } catch {
    address = null;
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, error: SIGN_IN_WRONG };

  try {
    const attempt = supabase.auth.signInWithPassword({ email: address ?? DUMMY_SIGN_IN_ADDRESS, password });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SignInTimeout("timeout")), SUPABASE_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([attempt, timeout]).finally(() => clearTimeout(timer));
    if (error && isSupabaseRateLimit(error)) {
      return { ok: false, error: SIGN_IN_TOO_MANY, limited: supabaseBusy() };
    }
    if (error || !address || !data?.user) return { ok: false, error: SIGN_IN_WRONG };
    return { ok: true, data };
  } catch (err) {
    if (err instanceof SignInTimeout) return { ok: false, error: SIGN_IN_TOO_MANY, limited: supabaseBusy() };
    return { ok: false, error: SIGN_IN_WRONG };
  }
}
