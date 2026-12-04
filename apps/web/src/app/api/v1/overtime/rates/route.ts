import { NextRequest, NextResponse } from "next/server";
import { getPolicy } from "@/lib/policies";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { readWorkPolicy } from "@/lib/overtime/policy";
import { saveOvertimeRates } from "@/lib/overtime/rates";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/overtime/rates — the company rate and every active person's
 * own rate (null = the company rate). PUT saves changed rows. Both need
 * policy.edit, like the settings page.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE", requiredPermission: "policy.edit" });
    if (!auth.ok) return apiAuthError(auth);
    const tenantId = auth.session.tenant.id;

    const [policy, members] = await Promise.all([
      getPolicy<Record<string, unknown>>(tenantId, "attendance").catch(() => null),
      auth.db.tenantMembership.findMany({
        where: { tenantId, status: "ACTIVE" },
        select: {
          id: true,
          employeeCode: true,
          overtimeRatePerHour: true,
          user: { select: { displayName: true, email: true } },
        },
        orderBy: { user: { displayName: "asc" } },
      }),
    ]);

    return NextResponse.json({
      ok: true,
      data: {
        companyRate: readWorkPolicy(policy).overtimeRatePerHour,
        people: members.map((m) => ({
          membershipId: m.id,
          name: m.user.displayName || m.user.email?.split("@")[0] || "Team member",
          employeeCode: m.employeeCode,
          ratePerHour: m.overtimeRatePerHour == null ? null : Number(m.overtimeRatePerHour),
        })),
      },
    });
  } catch (err: unknown) {
    console.error("[API_V1_OVERTIME_RATES_GET]", err);
    return NextResponse.json({ ok: false, error: "The rates could not be loaded. Try again." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE", requiredPermission: "policy.edit" });
    if (!auth.ok) return apiAuthError(auth);

    const body = await req.json().catch(() => ({}));
    const result = await saveOvertimeRates(auth.session, body?.rates);
    if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
    return NextResponse.json({ ok: true, message: result.message });
  } catch (err: unknown) {
    console.error("[API_V1_OVERTIME_RATES_PUT]", err);
    return NextResponse.json({ ok: false, error: "The rates could not be saved. Try again." }, { status: 500 });
  }
}
