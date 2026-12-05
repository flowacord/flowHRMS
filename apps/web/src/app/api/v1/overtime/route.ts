import { NextRequest, NextResponse } from "next/server";
import { settleOvertimeQuietly } from "@/lib/overtime/settle";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { seesWholeCompany } from "@/lib/authz/scope";
import { decideOvertime, listOvertime, monthRange, overtimeMonthSummary } from "@/lib/overtime/service";

export const dynamic = "force-dynamic";

const NO_STORE = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

/** YYYY-MM of now in the company's timezone. */
function currentMonth(timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: timezone }).formatToParts(
    new Date(),
  );
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}`;
}

const REFUSAL_STATUS = { INVALID: 400, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409 } as const;

function bad(error: string, status = 400) {
  return NextResponse.json({ ok: false, error }, { status });
}

/**
 * GET /api/v1/overtime?view=mine|team|summary&month=YYYY-MM
 * mine/team list the month's overtime; summary is the month's pay summary
 * (empty unless the caller sees the whole company). The month defaults to
 * the current one in the company's timezone. `companyWide` tells the phone
 * whether the caller runs the whole company (Owner, Super Admin, Admin,
 * HR): it shows the Team and Summary tabs to them, as the web does.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE" });
    if (!auth.ok) return apiAuthError(auth);
    const session = auth.session;

    const params = req.nextUrl.searchParams;
    const view = params.get("view") ?? "mine";
    if (view !== "mine" && view !== "team" && view !== "summary") {
      return bad("Choose mine, team or summary.");
    }
    const month = params.get("month") ?? currentMonth(session.tenant.timezone);
    if (!monthRange(month, session.tenant.timezone)) {
      return bad("The month must look like 2026-12.");
    }

    // Approvers and payroll read the company's overtime: settle it first,
    // so overtime past its cut-off isn't shown as Running (lib/overtime/settle.ts).
    if (view !== "mine") await settleOvertimeQuietly(session.tenant.id, session.tenant.timezone);
    const data =
      view === "summary" ? await overtimeMonthSummary(session, month) : await listOvertime(session, { view, month });
    return NextResponse.json(
      { ok: true, data, companyWide: seesWholeCompany(session.membership.roleKey) },
      { headers: NO_STORE },
    );
  } catch (err: unknown) {
    console.error("[API_V1_OVERTIME_GET]", err);
    return bad("Overtime could not be loaded. Try again.", 500);
  }
}

/**
 * PATCH /api/v1/overtime — approve or reject one overtime request. The
 * permission and team-scope checks live in decideOvertime.
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE" });
    if (!auth.ok) return apiAuthError(auth);

    const body = await req.json().catch(() => null);
    const { requestId, decision, minutes, reason } = (body ?? {}) as Record<string, unknown>;
    if (typeof requestId !== "string" || !requestId.trim()) return bad("That decision could not be read. Try again.");
    if (decision !== "APPROVED" && decision !== "REJECTED") return bad("Choose approve or reject.");
    if (minutes !== undefined && (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 0)) {
      return bad("Minutes must be a whole number, zero or more.");
    }
    if (reason !== undefined && typeof reason !== "string") return bad("The reason must be text.");

    const result = await decideOvertime(auth.session, {
      requestId,
      decision,
      ...(minutes !== undefined ? { minutes } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
    if (!result.ok) {
      // Same words the web shows; the code tells the app what kind of no.
      return bad(result.error, REFUSAL_STATUS[result.code ?? "INVALID"]);
    }
    return NextResponse.json({ ok: true, message: result.message });
  } catch (err: unknown) {
    console.error("[API_V1_OVERTIME_PATCH]", err);
    return bad("The decision could not be saved. Try again.", 500);
  }
}
