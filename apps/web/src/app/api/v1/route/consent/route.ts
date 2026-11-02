import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { setWorkRouteConsent } from "@/lib/route/consent";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/route/consent  { granted: boolean }
 *
 * The optional `work_route` choice of the employee notice, from the
 * phone's disclosure screen (ROUTE-TRACKING.md §3).
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);
    const parsed = z.object({ granted: z.boolean() }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Say yes or no." }, { status: 400 });
    const result = await setWorkRouteConsent(auth.session, parsed.data.granted, "toggle:work-route/mobile");
    if (!result.ok) return NextResponse.json(result, { status: 409 });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[API_V1_ROUTE_CONSENT]", err);
    return NextResponse.json({ ok: false, error: "Couldn't save your choice. Try again." }, { status: 500 });
  }
}
