import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { loadFieldHome } from "@/lib/field-visits/service";
import { sentUpdates } from "@/lib/field-visits/taps";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/field-visits
 *
 * The app's field visits screen: where the person is in their day (at the
 * office, out, at a place), the next taps, the company's places and
 * purposes, and the updates they sent today. `home` is null when this
 * person doesn't record visits (module off, rules unpublished, owner, not
 * in scope) — the same rule as the website's home card.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);
    const home = await loadFieldHome(auth.session);
    return NextResponse.json({
      ok: true,
      data: { home, updates: home ? await sentUpdates(auth.session) : [] },
    });
  } catch (err) {
    console.error("[API_V1_FIELD_VISITS]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load field visits. Try again." }, { status: 500 });
  }
}
