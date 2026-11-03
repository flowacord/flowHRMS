import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { sendUpdate } from "@/lib/field-visits/taps";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/field-visits/updates  { text }
 *
 * A status update for the reporting manager while working ("stuck in
 * traffic", "customer not available"). Information only; a refusal answers
 * 409 with the reason to show.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "FIELD_VISITS" });
    if (!auth.ok) return apiAuthError(auth);
    const body: unknown = await req.json().catch(() => null);
    const text = body && typeof body === "object" ? (body as { text?: unknown }).text : undefined;
    const result = await sendUpdate(auth.session, { text: typeof text === "string" ? text : "" });
    return NextResponse.json(result, { status: result.ok ? 200 : 409 });
  } catch (err) {
    console.error("[API_V1_FIELD_VISITS_UPDATES]", err);
    return NextResponse.json({ ok: false, error: "Your update didn't go through. Try again." }, { status: 500 });
  }
}
