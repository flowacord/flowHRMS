import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { arrive, backAtOffice, goingOut, leave, type TapResult } from "@/lib/field-visits/taps";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/field-visits/taps
 * Body: { tap: "GOING_OUT" | "ARRIVE" | "LEAVE" | "BACK", ...the tap }
 *
 * The same four taps as the website's visit card (lib/field-visits/taps.ts),
 * with the same rules, audit events and notices to the reporting manager.
 * A refused tap answers 409 with the reason to show.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "FIELD_VISITS" });
    if (!auth.ok) return apiAuthError(auth);
    const body: unknown = await req.json().catch(() => null);
    const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

    let result: TapResult;
    switch (input.tap) {
      case "GOING_OUT":
        result = await goingOut(auth.session, input as Parameters<typeof goingOut>[1]);
        break;
      case "ARRIVE":
        result = await arrive(auth.session, input as Parameters<typeof arrive>[1]);
        break;
      case "LEAVE":
        result = await leave(auth.session, input as Parameters<typeof leave>[1]);
        break;
      case "BACK":
        result = await backAtOffice(auth.session, input as Parameters<typeof backAtOffice>[1]);
        break;
      default:
        return NextResponse.json({ ok: false, error: "That tap could not be read. Try again." }, { status: 400 });
    }
    return NextResponse.json(result, { status: result.ok ? 200 : 409 });
  } catch (err) {
    console.error("[API_V1_FIELD_VISITS_TAPS]", err);
    return NextResponse.json({ ok: false, error: "That tap didn't go through. Try again." }, { status: 500 });
  }
}
