import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * Mobile & Web Payslips API (GET /api/v1/payslips)
 *
 * Implements Constitution §6 & Security Boundaries:
 * - Employees only see their own payslips.
 * - Drafts are NEVER shown to employees — payslips appear only once approved.
 * - Complete mathematical breakdown of attendance and salary components.
 * - Authenticated caller strictly verified via resolveApiAuth (no client header trust).
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const membership = auth.membership;
    const { searchParams } = new URL(req.url);
    const slipId = searchParams.get("id");
    const requestedMemberId = searchParams.get("membershipId");
    const fy = searchParams.get("fy") || "FY 2026-27";

    const isPrivileged =
      auth.isOwner ||
      auth.membership.permissions.has("payroll.view") ||
      ["ADMIN", "SUPER_ADMIN", "HR"].includes(auth.role.key);

    // Regular employees can ONLY query their own payslips
    if (requestedMemberId && requestedMemberId !== membership.id && !isPrivileged) {
      return NextResponse.json(
        { ok: false, error: "Access denied. You can only view your own payslips." },
        { status: 403 }
      );
    }

    // If privileged and requesting a specific member's slips, verify member belongs to this tenant
    if (requestedMemberId && isPrivileged && requestedMemberId !== membership.id) {
      const targetMember = await db.tenantMembership.findFirst({
        where: { id: requestedMemberId, tenantId: membership.tenantId },
      });
      if (!targetMember) {
        return NextResponse.json(
          { ok: false, error: "Employee not found in this company." },
          { status: 404 }
        );
      }
    }

    const targetMembershipId = isPrivileged && requestedMemberId ? requestedMemberId : membership.id;

    // 1. Single payslip detail request
    if (slipId && isUuid(slipId)) {
      const line = await db.payrollLine.findFirst({
        where: {
          id: slipId,
          tenantId: membership.tenantId,
          ...(isPrivileged ? {} : { membershipId: membership.id }),
        },
        include: {
          run: true,
          adjustments: { orderBy: { createdAt: "asc" } },
          membership: {
            include: {
              user: { select: { displayName: true, email: true } },
              tenant: { select: { name: true, slug: true } },
            },
          },
        },
      });

      if (!line) {
        return NextResponse.json({ ok: false, error: "Payslip not found." }, { status: 404 });
      }

      // Employees never see unapproved runs
      if (!isPrivileged && line.run.status !== "APPROVED") {
        return NextResponse.json({ ok: false, error: "Payslip has not been approved yet." }, { status: 403 });
      }

      const periodDate = new Date(line.run.periodMonth);
      const monthName = periodDate.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
      const lastDay = line.calendarDays || 30;

      return NextResponse.json({
        ok: true,
        data: {
          id: line.id,
          runId: line.runId,
          month: monthName,
          period: `01 ${monthName.slice(0, 3)} ${periodDate.getUTCFullYear()} - ${lastDay} ${monthName.slice(0, 3)} ${periodDate.getUTCFullYear()}`,
          employeeName: line.membership.user.displayName,
          employeeCode: line.membership.employeeCode,
          companyName: line.membership.tenant.name,
          grossEarnings: Number(line.gross),
          totalDeductions: Number(line.deductionTotal),
          adjustmentTotal: Number(line.adjustmentTotal),
          netPayable: Number(line.net),
          status: line.run.status === "APPROVED" ? "DISBURSED" : "CALCULATED",
          disbursedOn: line.run.approvedAt
            ? new Date(line.run.approvedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
            : "Pending Approval",
          paymentMode: "Direct Bank Transfer",
          pdfUrl: `/api/v1/payslips/download?id=${line.id}`,
          attendance: {
            calendarDays: line.calendarDays,
            workingDays: line.workingDays,
            weeklyOffDays: line.weeklyOffDays,
            holidayDays: line.holidayDays,
            presentDays: Number(line.presentDays),
            paidLeaveDays: Number(line.paidLeaveDays),
            unpaidDays: Number(line.unpaidDays),
            payableDays: Number(line.payableDays),
            lateMinutes: line.lateMinutes,
            lateDeductionDays: Number(line.lateDeductionDays),
          },
          earnings: (line.earnings as any[]) ?? [],
          deductions: (line.deductions as any[]) ?? [],
          adjustments: line.adjustments.map((a) => ({
            label: a.label,
            amount: Number(a.amount),
            reason: a.reason,
          })),
        },
      });
    }

    // 2. List of payslips for employee
    const lines = await db.payrollLine.findMany({
      where: {
        tenantId: membership.tenantId,
        membershipId: targetMembershipId,
        status: "READY",
        run: { status: "APPROVED" }, // Constitution §6: Never show drafts to employees
      },
      include: {
        run: true,
        adjustments: { orderBy: { createdAt: "asc" } },
        membership: {
          include: {
            user: { select: { displayName: true, email: true } },
            tenant: { select: { name: true } },
          },
        },
      },
      orderBy: { run: { periodMonth: "desc" } },
      take: 24,
    });

    const payslips = lines.map((line) => {
      const periodDate = new Date(line.run.periodMonth);
      const monthName = periodDate.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
      const lastDay = line.calendarDays || 30;

      return {
        id: line.id,
        runId: line.runId,
        month: monthName,
        period: `01 ${monthName.slice(0, 3)} ${periodDate.getUTCFullYear()} - ${lastDay} ${monthName.slice(0, 3)} ${periodDate.getUTCFullYear()}`,
        employeeName: line.membership.user.displayName,
        employeeCode: line.membership.employeeCode,
        companyName: line.membership.tenant.name,
        grossEarnings: Number(line.gross),
        totalDeductions: Number(line.deductionTotal),
        adjustmentTotal: Number(line.adjustmentTotal),
        netPayable: Number(line.net),
        status: "DISBURSED",
        disbursedOn: line.run.approvedAt
          ? new Date(line.run.approvedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
          : "—",
        paymentMode: "Direct Bank Transfer",
        pdfUrl: `/api/v1/payslips/download?id=${line.id}`,
        attendance: {
          calendarDays: line.calendarDays,
          workingDays: line.workingDays,
          weeklyOffDays: line.weeklyOffDays,
          holidayDays: line.holidayDays,
          presentDays: Number(line.presentDays),
          paidLeaveDays: Number(line.paidLeaveDays),
          unpaidDays: Number(line.unpaidDays),
          payableDays: Number(line.payableDays),
          lateMinutes: line.lateMinutes,
          lateDeductionDays: Number(line.lateDeductionDays),
        },
        earnings: (line.earnings as any[]) ?? [],
        deductions: (line.deductions as any[]) ?? [],
        adjustments: line.adjustments.map((a) => ({
          label: a.label,
          amount: Number(a.amount),
          reason: a.reason,
        })),
      };
    });

    return NextResponse.json({
      ok: true,
      financialYear: fy,
      data: payslips,
    });
  } catch (error: any) {
    console.error("Error in /api/v1/payslips:", error);
    return NextResponse.json(
      { ok: false, error: error?.message || "Failed to load payslips" },
      { status: 500 }
    );
  }
}
