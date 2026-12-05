"use server";

import { headers } from "next/headers";
import { NextRequest } from "next/server";
import { parseSignInIdentifier } from "@flowhrms/validation";
import { safeNextPath } from "@/lib/auth/safe-next";
import { hiddenSignInAddress, resolveSignInAddress } from "@/lib/auth/sign-in-identifier";
import { checkRateLimit } from "@/lib/security/rate-limiter";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type SignInResult =
  | { ok: true; redirectTo: string }
  | { ok: false; error: "Wrong email/mobile or password." | "Too many attempts. Try again in a few minutes." };

const WRONG = "Wrong email/mobile or password." as const;
const TOO_MANY = "Too many attempts. Try again in a few minutes." as const;
const WINDOW_SECONDS = 10 * 60;

/** The address tried when nothing resolves, so a miss costs what a wrong password does. */
const DUMMY_ADDRESS = hiddenSignInAddress("nobody");

/**
 * Sign in with an email or an Indian mobile number, plus a password.
 *
 * Runs on the server so a mobile number can be turned into the address
 * Supabase signs in with without telling the browser which numbers exist.
 * The server Supabase client sets the session cookies, as the browser
 * client did before.
 *
 * Every failure — unknown identifier, malformed identifier, wrong password,
 * a person with no sign-in — returns the same message and does the same
 * work: when no address resolves, Supabase is still asked with a dummy one.
 */
export async function signInAction(input: {
  identifier: string;
  password: string;
  next?: string;
}): Promise<SignInResult> {
  const identifier = typeof input?.identifier === "string" ? input.identifier.trim() : "";
  const password = typeof input?.password === "string" ? input.password : "";

  // The limit key: the normalised number or lower-cased email, so spelling
  // a number differently does not buy more guesses.
  const parsed = parseSignInIdentifier(identifier);
  const key = parsed.kind === "mobile" ? parsed.phone : parsed.kind === "email" ? parsed.email : identifier;

  // checkRateLimit reads the caller's address from a request's headers; a
  // server action has no request object, so one is made from its headers.
  const req = new NextRequest("http://localhost/sign-in", { headers: new Headers(await headers()) });
  const [perIdentifier, perIp] = await Promise.all([
    checkRateLimit(req, { action: "sign-in", identifier: key, maxRequests: 10, windowSeconds: WINDOW_SECONDS }),
    checkRateLimit(req, { action: "sign-in", maxRequests: 30, windowSeconds: WINDOW_SECONDS }),
  ]);
  if (!perIdentifier.allowed || !perIp.allowed) return { ok: false, error: TOO_MANY };

  let address: string | null = null;
  try {
    address = await resolveSignInAddress(identifier);
  } catch {
    address = null;
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, error: WRONG };

  try {
    const { error } = await supabase.auth.signInWithPassword({
      email: address ?? DUMMY_ADDRESS,
      password,
    });
    if (error || !address) return { ok: false, error: WRONG };
  } catch {
    return { ok: false, error: WRONG };
  }

  return { ok: true, redirectTo: safeNextPath(input.next) };
}
