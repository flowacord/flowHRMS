"use server";

import { headers } from "next/headers";
import { NextRequest } from "next/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import { attemptSignIn, SIGN_IN_TOO_MANY, SIGN_IN_WRONG } from "@/lib/auth/sign-in-identifier";

export type SignInResult =
  | { ok: true; redirectTo: string }
  | { ok: false; error: typeof SIGN_IN_WRONG | typeof SIGN_IN_TOO_MANY };

/**
 * Sign in with an email or an Indian mobile number, plus a password.
 *
 * Runs on the server so a mobile number can be turned into the address
 * Supabase signs in with without telling the browser which numbers exist.
 * The server Supabase client sets the session cookies, as the browser
 * client did before. The checks are shared with the phone API
 * (attemptSignIn in lib/auth/sign-in-identifier.ts).
 */
export async function signInAction(input: {
  identifier: string;
  password: string;
  next?: string;
}): Promise<SignInResult> {
  const identifier = typeof input?.identifier === "string" ? input.identifier.trim() : "";
  const password = typeof input?.password === "string" ? input.password : "";

  // checkRateLimit reads the caller's address from a request's headers; a
  // server action has no request object, so one is made from its headers.
  const req = new NextRequest("http://localhost/sign-in", { headers: new Headers(await headers()) });
  const result = await attemptSignIn(identifier, password, req);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, redirectTo: safeNextPath(input.next) };
}
