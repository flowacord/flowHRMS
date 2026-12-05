import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { requestEmailConfirmation } from "@/lib/account/email-confirm";
import { logFailure } from "@/lib/security/log-failure";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/v1/account/email { email } — the phone app's "Add an email".
 * Only for the signed-in person, only while their sign-in is the hidden
 * address: the same code as the website's My account. It mails a link; the
 * email becomes theirs only when they open it.
 */
export async function POST(req: NextRequest) {
  const auth = await resolveApiAuth(req);
  if (!auth.ok) return apiAuthError(auth);

  try {
    const body = (await req.json().catch(() => ({}))) as { email?: unknown };
    const result = await requestEmailConfirmation(auth.session, typeof body.email === "string" ? body.email : "");
    if (result.ok) {
      return NextResponse.json(
        { ok: true, message: "Check your inbox. Open the link we sent to confirm this email." },
        { headers: NO_STORE },
      );
    }
    const status = result.code === "limit" ? 429 : result.code === "send" ? 502 : 400;
    return NextResponse.json({ ok: false, error: result.error }, { status, headers: NO_STORE });
  } catch (err) {
    logFailure("[api/v1/account/email POST]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't add your email. Try again." },
      { status: 500, headers: NO_STORE },
    );
  }
}
