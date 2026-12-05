import { NextRequest, NextResponse } from "next/server";
import { parseSignInIdentifier } from "@flowhrms/validation";
import { requestSmsResetAction } from "@/lib/auth/password-reset";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/v1/auth/forgot-password   body { identifier }   (no session)
 *
 * The phone app's "Forgot password", the same two ways as the website's
 * (app/(auth)/forgot-password/ForgotPasswordForm.tsx):
 *
 *  - an email: `{ next: "email" }`. As on the website, the reset email is
 *    asked for from the device with Supabase's own call, which answers alike
 *    for every address; nothing is looked up here.
 *  - a mobile number: requestSmsResetAction (lib/auth/password-reset.ts).
 *    `{ next: "code" }` when SMS reset is on, `{ next: "ask-admin" }` when it
 *    is off (SMS_RESET_ENABLED) — the same reply whether or not the number
 *    belongs to anyone, so this cannot be used to find out who has an account.
 *
 * Which of the two it is depends only on what was typed. The reply never
 * repeats it.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const identifier = typeof body?.identifier === "string" ? body.identifier.trim() : "";
  const parsed = identifier.length > 0 && identifier.length <= 320 ? parseSignInIdentifier(identifier) : { kind: "invalid" as const };

  if (parsed.kind === "invalid") {
    return NextResponse.json(
      {
        ok: false,
        error: "Enter a valid email address or mobile number.",
        fieldErrors: { identifier: "Enter a valid email address or mobile number." },
      },
      { status: 400, headers: NO_STORE },
    );
  }
  if (parsed.kind === "email") {
    return NextResponse.json({ ok: true, next: "email" }, { headers: NO_STORE });
  }

  const result = await requestSmsResetAction(identifier);
  return NextResponse.json({ ok: true, next: result.next }, { headers: NO_STORE });
}
