import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { setVisitLocationConsent } from "@/lib/consent/visit-location";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/field-visits/location-consent  { granted: boolean }
 *
 * The optional `visit_location` choice of the employee notice: location is
 * saved at each visit tap, never in between (FIELD-VISITS-MODULE.md §9).
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);
    const parsed = z.object({ granted: z.boolean() }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Say yes or no." }, { status: 400 });
    const result = await setVisitLocationConsent(auth.session, parsed.data.granted, "toggle:visit-location/mobile");
    if (!result.ok) return NextResponse.json(result, { status: 409 });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[API_V1_FIELD_VISITS_LOCATION_CONSENT]", err);
    return NextResponse.json({ ok: false, error: "Couldn't save your choice. Try again." }, { status: 500 });
  }
}
