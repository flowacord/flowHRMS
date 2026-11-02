import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { loadFieldVisitsPolicy } from "@/lib/field-visits/access";
import { setRouteTracking } from "@/lib/route/service";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/v1/route/tracked  { membershipId, enabled }
 *
 * Switch route tracking on or off for one person. Needs `fieldvisits.view`
 * and the company switch in the field visit rules; audited.
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "FIELD_VISITS", requiredPermission: "fieldvisits.view" });
    if (!auth.ok) return apiAuthError(auth);
    const parsed = z
      .object({ membershipId: z.string().uuid(), enabled: z.boolean() })
      .safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Choose a person." }, { status: 400 });
    const published = await loadFieldVisitsPolicy(auth.session.tenant.id);
    if (!published?.policy.routeTracking) {
      return NextResponse.json(
        { ok: false, error: "Turn route tracking on in the field visit rules first." },
        { status: 409 },
      );
    }
    const result = await setRouteTracking(
      auth.session,
      parsed.data.membershipId,
      parsed.data.enabled,
      published.policy,
    );
    if (!result.ok) return NextResponse.json(result, { status: 409 });
    return NextResponse.json({
      ok: true,
      message: parsed.data.enabled
        ? `${result.name}'s route will be recorded from their next check-in, once they agree.`
        : `${result.name}'s route is no longer recorded.`,
    });
  } catch (err) {
    console.error("[API_V1_ROUTE_TRACKED]", err);
    return NextResponse.json({ ok: false, error: "Couldn't save. Try again." }, { status: 500 });
  }
}
