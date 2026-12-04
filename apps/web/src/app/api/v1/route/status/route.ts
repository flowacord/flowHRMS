import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { loadTeamScope } from "@/lib/field-visits/team";
import { ROUTE_RETENTION_DAYS, routeStanding } from "@/lib/route/service";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/route/status
 *
 * Should this phone be recording the route right now — and if not, why
 * not — plus whether this person may open the team's routes. The app asks
 * on start, at check-in and whenever it comes to the front.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);
    const session = auth.session;
    const [standing, scope] = await Promise.all([routeStanding(session), loadTeamScope(session)]);
    return NextResponse.json({
      ok: true,
      data: {
        companyOn: standing.companyOn,
        enrolled: standing.enrolled,
        consented: standing.consented,
        dayOpen: Boolean(standing.day),
        checkInAt: standing.day?.checkInAt.toISOString() ?? null,
        // Only with a day open. After hours (the watch) it is false, so app
        // builds that know nothing of the watch stop recording; newer ones
        // read `watch` and only keep a recording already running.
        record: standing.stopReason === null && standing.day != null,
        stopReason: standing.stopReason,
        // After an automatic check-out, while the day can still get overtime:
        // keep a running recording going until this time (overtime spec §6.9).
        watch: standing.watch ? { until: standing.watch.until.toISOString() } : null,
        canViewTeam: standing.companyOn && scope !== null,
        retentionDays: ROUTE_RETENTION_DAYS,
      },
    });
  } catch (err) {
    console.error("[API_V1_ROUTE_STATUS]", err);
    return NextResponse.json({ ok: false, error: "Couldn't check route sharing. Try again." }, { status: 500 });
  }
}
