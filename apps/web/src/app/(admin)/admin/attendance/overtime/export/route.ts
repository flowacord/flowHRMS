import { checkAccess } from "@/lib/authz/guard";
import { devFixtureOffline } from "@/lib/auth/fixture";
import { overtimeMonthSummary } from "@/lib/overtime/service";
import { overtimeCsvFilename, overtimeSummaryCsv, resolveMonth } from "@/lib/overtime/screens";

export const dynamic = "force-dynamic";

/**
 * GET /admin/attendance/overtime/export?month=YYYY-MM — the month summary
 * on the Overtime screen as CSV. The same access as the screen; the rows
 * are `overtimeMonthSummary`'s, so anyone other than a company-wide role
 * gets the header alone. A wrong month falls back to this month, as on
 * the screen.
 */
export async function GET(request: Request) {
  const { session, decision } = await checkAccess({ module: "ATTENDANCE" });
  if (!decision.allowed) {
    return new Response(decision.message ?? "You don't have access to this.", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const month = resolveMonth(new URL(request.url).searchParams.get("month"), new Date(), session.tenant.timezone);
  const summary = devFixtureOffline() ? { rows: [] } : await overtimeMonthSummary(session, month);

  return new Response(overtimeSummaryCsv(summary.rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${overtimeCsvFilename(month)}"`,
      "Cache-Control": "no-store",
    },
  });
}
