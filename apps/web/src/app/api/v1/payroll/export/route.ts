import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { escapeCsvCell } from "@/lib/csv";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { workDateInTimezone } from "@/lib/attendance/policy";

export const dynamic = "force-dynamic";

type ExportLine = Prisma.PayrollLineGetPayload<{
  include: { membership: { include: { user: true } } };
}>;

/**
 * GET /api/v1/payroll/export?period=YYYY-MM
 * Generates and downloads real CSV of the tenant's payroll register
 */
export async function GET(req: NextRequest) {
  try {
    // Everyone's net pay: the same guard as /admin/payroll.
    const auth = await resolveApiAuth(req, { module: "PAYROLL", requiredPermission: "payroll.view" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const { searchParams } = new URL(req.url);
    const periodParam = searchParams.get("period"); // e.g. "2026-10"

    const tenantId = auth.session.tenant.id;

    if (periodParam && !/^\d{4}-\d{2}$/.test(periodParam)) {
      return NextResponse.json({ ok: false, error: "Choose a payroll month (YYYY-MM)." }, { status: 400 });
    }

    // Determine target month — this month on the company's clock by default
    const thisMonth = workDateInTimezone(new Date(), auth.session.tenant.timezone).toISOString().slice(0, 7);
    const targetPeriod = new Date(`${periodParam ?? thisMonth}-01T00:00:00.000Z`);

    const monthLabel = targetPeriod.toLocaleDateString("en-IN", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });

    const run = await db.payrollRun.findFirst({
      where: {
        tenantId,
        periodMonth: targetPeriod,
      },
    });

    let lines: ExportLine[] = [];
    if (run) {
      lines = await db.payrollLine.findMany({
        where: { runId: run.id, tenantId },
        include: {
          membership: { include: { user: true } },
        },
        orderBy: { createdAt: "asc" },
      });
    }

    const headers = [
      "Employee Code",
      "Employee Name",
      "Designation",
      "Present Days",
      "Paid Leaves",
      "Unpaid Days",
      "Late Marks",
      "Late Deduction Days",
      "Payable Days",
      "Gross Salary (INR)",
      "Total Deductions (INR)",
      "Net Payable (INR)",
      "Status",
    ];

    // Only calculated figures — an uncalculated month exports the header
    // alone rather than made-up salaries.
    const rows: (string | number)[][] = lines.map((line) => [
      line.membership.employeeCode || "N/A",
      line.membership.user.displayName,
      line.membership.designation || "Staff",
      Number(line.presentDays),
      Number(line.paidLeaveDays),
      Number(line.unpaidDays),
      line.lateMinutes > 0 ? Math.ceil(line.lateMinutes / 30) : 0,
      Number(line.lateDeductionDays),
      Number(line.payableDays),
      Number(line.gross),
      Number(line.deductionTotal),
      Number(line.net),
      run?.status || "CALCULATED",
    ]);

    const filename = `Payroll_Register_${monthLabel.replace(/\s+/g, "_")}.csv`;
    const headerLine = headers.map(escapeCsvCell).join(",");
    const bodyLines = rows.map((r) => r.map(escapeCsvCell).join(","));
    const csvContent = [headerLine, ...bodyLines].join("\r\n");

    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    console.error("[api/v1/payroll/export]", err);
    return new NextResponse("Couldn't export payroll. Try again.", { status: 500 });
  }
}
