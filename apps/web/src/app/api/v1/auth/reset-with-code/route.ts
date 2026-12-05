import { NextRequest, NextResponse } from "next/server";
import { completeSmsResetAction } from "@/lib/auth/password-reset";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/v1/auth/reset-with-code   body { identifier, code, password }   (no session)
 *
 * Finish an SMS reset from the phone app: completeSmsResetAction
 * (lib/auth/password-reset.ts) checks the code (10 minutes, 5 tries) and the
 * new password, and sets it. Its refusals are generic ("Wrong or expired
 * code.") and are passed on as they are. Works only while SMS reset is on.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const identifier = typeof body?.identifier === "string" ? body.identifier : "";
  const code = typeof body?.code === "string" ? body.code : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!identifier.trim() || !code.trim() || !password) {
    return NextResponse.json(
      { ok: false, error: "Enter the code and a new password." },
      { status: 400, headers: NO_STORE },
    );
  }

  const result = await completeSmsResetAction({ identifier, code, password });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 400, headers: NO_STORE });
  }
  return NextResponse.json(
    { ok: true, message: "Your password is changed. Sign in with your new password." },
    { headers: NO_STORE },
  );
}
