import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { loadTeamContext, teamMember } from "@/lib/field-visits/team";
import { dateKeyIn } from "@/lib/field-visits/state";
import { serializeDayRoute } from "@/lib/route/serialize";
import { loadDayRoute } from "@/lib/route/service";

export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/v1/route/day?membershipId=<id>&date=YYYY-MM-DD
 *
 * One person's day route: the line, stops, moves, gaps and flags. Your own
 * always; someone else's only if you look after them (field visits'
 * audience), and opening it is written to the activity log.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "FIELD_VISITS" });
    if (!auth.ok) return apiAuthError(auth);
    const session = auth.session;
    const asked = req.nextUrl.searchParams.get("membershipId");
    const membershipId = asked && UUID.test(asked) ? asked : session.membership.id;

    let person: { name: string; designation: string | null } = {
      name: session.user.displayName,
      designation: null,
    };
    if (membershipId !== session.membership.id) {
      const context = await loadTeamContext(session);
      const member = context.ok ? await teamMember(session, context.scope, membershipId) : null;
      if (!member) {
        return NextResponse.json({ ok: false, error: "You can't see this person's route." }, { status: 403 });
      }
      person = { name: member.name, designation: member.designation };
    }

    const today = dateKeyIn(new Date(), session.tenant.timezone);
    const askedDate = req.nextUrl.searchParams.get("date");
    const date = askedDate && DATE.test(askedDate) && askedDate <= today ? askedDate : today;
    const view = await loadDayRoute(session, membershipId, new Date(`${date}T00:00:00.000Z`));

    return NextResponse.json({
      ok: true,
      data: {
        date,
        today,
        person: { membershipId, ...person },
        day: view
          ? {
              checkInAt: view.checkInAt.toISOString(),
              checkOutAt: view.checkOutAt?.toISOString() ?? null,
              recorded: view.recorded,
              summaryOnly: view.summaryOnly,
              batteryPct: view.lastBatteryPct,
              ...serializeDayRoute(view.route),
            }
          : null,
      },
    });
  } catch (err) {
    console.error("[API_V1_ROUTE_DAY]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load the route. Try again." }, { status: 500 });
  }
}
