import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { loadTeamContext, scopeDepartments } from "@/lib/field-visits/team";
import { dateKeyIn } from "@/lib/field-visits/state";
import { formatKm } from "@/lib/route/analyse";
import { liveStatusText } from "@/lib/route/serialize";
import { loadTeamRoutes } from "@/lib/route/service";
import { routeTrackingOn } from "@/lib/route/switch";

export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/v1/route/team?date=YYYY-MM-DD&department=<id>
 *
 * The people this viewer looks after whose route is recorded, with where
 * each was last seen (ROUTE-TRACKING.md §6). Same audience as field visits.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "FIELD_VISITS" });
    if (!auth.ok) return apiAuthError(auth);
    const session = auth.session;
    const context = await loadTeamContext(session);
    if (!context.ok) {
      return NextResponse.json({ ok: false, error: "You don't look after anyone's field visits." }, { status: 403 });
    }
    const today = dateKeyIn(new Date(), session.tenant.timezone);
    const asked = req.nextUrl.searchParams.get("date");
    const date = asked && DATE.test(asked) && asked <= today ? asked : today;
    const dept = req.nextUrl.searchParams.get("department");
    const departments = await scopeDepartments(session, context.scope);
    const departmentId = dept && UUID.test(dept) && departments.some((d) => d.id === dept) ? dept : null;

    const [{ rows, team }, companyOn] = await Promise.all([
      loadTeamRoutes(session, context.scope, context.policy, date, departmentId),
      routeTrackingOn(session),
    ]);
    return NextResponse.json({
      ok: true,
      data: {
        date,
        today,
        companyOn,
        // No per-person choice any more (lib/route/switch.ts); older app
        // builds hide "Who's tracked" when this is false.
        canChooseTracked: false,
        departments,
        people: rows.map((r) => ({
          membershipId: r.member.membershipId,
          name: r.member.name,
          designation: r.member.designation,
          departmentName: r.member.departmentName,
          enrolled: r.enrolled,
          status: r.status,
          statusText: liveStatusText(r.status),
          checkInAt: r.checkInAt?.toISOString() ?? null,
          checkOutAt: r.checkOutAt?.toISOString() ?? null,
          last: r.last ? { lat: r.last.lat, lng: r.last.lng, at: r.last.at.toISOString() } : null,
          batteryPct: r.batteryPct,
          distanceM: r.distanceM,
          distanceText: formatKm(r.distanceM),
          flagCount: r.flagCount,
        })),
        team: team.map((m) => ({
          membershipId: m.membershipId,
          name: m.name,
          designation: m.designation,
          enrolled: m.enrolled,
        })),
      },
    });
  } catch (err) {
    console.error("[API_V1_ROUTE_TEAM]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load the team's routes. Try again." }, { status: 500 });
  }
}
