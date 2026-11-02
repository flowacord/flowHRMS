import { NextRequest, NextResponse } from "next/server";
import type { PayslipComponentLine } from "@/lib/payroll/engine";
import { resolveApiAuth, isUuid } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    // Same gate as the web's payslip pages: module on; anyone else's needs
    // payroll.view (lib/payroll/payslip.ts loadPayslip).
    const auth = await resolveApiAuth(req, { module: "PAYROLL" });
    if (!auth.ok) {
      return new NextResponse(auth.error, { status: auth.status });
    }

    const { searchParams } = new URL(req.url);
    const slipId = searchParams.get("id");

    if (!slipId || !isUuid(slipId)) {
      return new NextResponse("Invalid payslip ID format", { status: 400 });
    }

    const db = auth.db;
    const line = await db.payrollLine.findFirst({
      where: {
        id: slipId,
        tenantId: auth.session.tenant.id,
      },
      include: {
        run: true,
        adjustments: true,
        membership: {
          include: {
            user: true,
            tenant: true,
          },
        },
      },
    });

    if (!line) {
      return new NextResponse("Payslip not found or access denied", { status: 404 });
    }

    // Authorization checks:
    // 1. Employees can ONLY download their own payslip
    // 2. Administrators / HR with payroll.view can download any employee's payslip in this tenant
    const isSelf = line.membershipId === auth.membership.id;
    const isPrivileged = auth.session.permissions.has("payroll.view");

    if (!isSelf && !isPrivileged) {
      return new NextResponse(
        "Access denied. You do not have permission to download another employee's salary statement.",
        { status: 403 }
      );
    }

    // Employees cannot see unapproved runs (Constitution §6)
    if (!isPrivileged && line.run.status !== "APPROVED") {
      return new NextResponse("Payslip has not been approved for release yet.", { status: 403 });
    }

    const periodDate = new Date(line.run.periodMonth);
    const monthName = periodDate.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
    const empName = line.membership.user.displayName;
    const empCode = line.membership.employeeCode || "N/A";
    const company = line.membership.tenant.name;

    const earnings = (line.earnings as PayslipComponentLine[] | null) || [];
    const deductions = (line.deductions as PayslipComponentLine[] | null) || [];

    const textContent = `
================================================================================
                          ${company.toUpperCase()}
                           OFFICIAL SALARY STATEMENT
================================================================================
Month & Year     : ${monthName}
Employee Name    : ${empName}
Employee Code    : ${empCode}
Email            : ${line.membership.user.email ?? "N/A"}
Designation      : ${line.membership.designation ?? "Staff"}
Pay Period       : 01 ${monthName.slice(0, 3)} - ${line.calendarDays} ${monthName.slice(0, 3)} ${periodDate.getUTCFullYear()}
Disbursed On     : ${line.run.approvedAt ? new Date(line.run.approvedAt).toLocaleDateString("en-IN", { timeZone: auth.session.tenant.timezone }) : "Pending"}
Status           : ${line.run.status}
--------------------------------------------------------------------------------
ATTENDANCE & DAYS SUMMARY:
  Total Days in Month    : ${line.calendarDays}
  Working Days           : ${line.workingDays}
  Weekly Offs (Paid)     : ${line.weeklyOffDays}
  Paid Holidays          : ${line.holidayDays}
  Present Days           : ${Number(line.presentDays)}
  Paid Leave Days        : ${Number(line.paidLeaveDays)}
  Unpaid Leave Days      : ${Number(line.unpaidDays)}
  Payable Days           : ${Number(line.payableDays)}
  Late Minutes           : ${line.lateMinutes}
  Late Deduction Days    : ${Number(line.lateDeductionDays)}
--------------------------------------------------------------------------------
EARNINGS:
${earnings.map((e) => `  ${e.name.padEnd(28)} : ₹${Number(e.amount).toLocaleString("en-IN")}`).join("\n")}
  ------------------------------------------------------------------------------
  GROSS EARNINGS               : ₹${Number(line.gross).toLocaleString("en-IN")}

DEDUCTIONS:
${deductions.map((d) => `  ${d.name.padEnd(28)} : ₹${Number(d.amount).toLocaleString("en-IN")}`).join("\n")}
  ------------------------------------------------------------------------------
  TOTAL DEDUCTIONS             : ₹${Number(line.deductionTotal).toLocaleString("en-IN")}
${
  line.adjustments.length > 0
    ? `\nADJUSTMENTS:\n${line.adjustments.map((a) => `  ${a.label.padEnd(28)} : ₹${Number(a.amount).toLocaleString("en-IN")} (${a.reason})`).join("\n")}\n  NET ADJUSTMENTS              : ₹${Number(line.adjustmentTotal).toLocaleString("en-IN")}`
    : ""
}
--------------------------------------------------------------------------------
NET PAYABLE                    : ₹${Number(line.net).toLocaleString("en-IN")}
--------------------------------------------------------------------------------
NOTE:
This document is system-generated and verified with tenant attendance and
payroll records in accordance with FlowHRMS Constitution §6.
Amounts are rounded to whole rupees (half-up).
================================================================================
`.trim();

    return new NextResponse(textContent, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="Payslip_${monthName.replace(/\s+/g, "_")}_${empCode}.txt"`,
      },
    });
  } catch (err) {
    console.error("[api/v1/payslips/download]", err);
    return new NextResponse("Couldn't prepare this payslip. Try again.", { status: 500 });
  }
}
