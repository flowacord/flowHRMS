import { NextRequest, NextResponse } from "next/server";
import { buildPayrollPreview, periodStart, currentPeriod } from "@/lib/payroll/service";
import { settleOvertimeQuietly } from "@/lib/overtime/settle";
import { periodLabel } from "@/lib/payroll/engine";
import { lineFigures, planLineWrites, type LineFigures } from "@/lib/payroll/lines";
import { lockPayrollRun } from "@/lib/payroll/lock";
import { getPolicyVersion } from "@/lib/policies";
import { recordAuditEvent } from "@/lib/audit";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

import { escapeCsvCell } from "@/lib/csv";

export const dynamic = "force-dynamic";

/** Same room as the web's Calculate (lib/payroll/actions.ts). */
const TX = { timeout: 60_000, maxWait: 10_000 };

function toJson<T>(value: T) {
  return JSON.parse(JSON.stringify(value));
}

function lineData(line: LineFigures) {
  return {
    status: line.status,
    statusReason: line.statusReason,
    calendarDays: line.calendarDays,
    workingDays: line.workingDays,
    weeklyOffDays: line.weeklyOffDays,
    holidayDays: line.holidayDays,
    presentDays: line.presentDays,
    paidLeaveDays: line.paidLeaveDays,
    unpaidDays: line.unpaidDays,
    payableDays: line.payableDays,
    lateMinutes: line.lateMinutes,
    lateDeductionDays: line.lateDeductionDays,
    earnings: toJson(line.earnings),
    deductions: toJson(line.deductions),
    gross: line.gross,
    deductionTotal: line.deductionTotal,
    adjustmentTotal: line.adjustmentTotal,
    net: line.net,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "P2002";
}

/**
 * Mobile Payroll API (GET & POST /api/v1/payroll)
 * Fully connected with live PostgreSQL database, attendance punches, and salary structures.
 */
export async function GET(req: NextRequest) {
  try {
    // Same guard as /admin/payroll (app/(admin)/admin/payroll/page.tsx).
    const auth = await resolveApiAuth(req, { module: "PAYROLL", requiredPermission: "payroll.view" });
    if (!auth.ok) return apiAuthError(auth);

    const session = auth.session;
    const tenantId = session.tenant.id;
    const db = auth.db;
    const { searchParams } = new URL(req.url);
    const tz = session.tenant.timezone || "Asia/Kolkata";
    const requestedPeriod = searchParams.get("period");

    let periodMonth: Date;
    if (requestedPeriod && /^\d{4}-\d{2}$/.test(requestedPeriod)) {
      const [y, m] = requestedPeriod.split("-").map(Number);
      periodMonth = periodStart(y, m);
    } else {
      // Find latest payroll run or use current period
      const latestRun = await db.payrollRun.findFirst({
        where: { tenantId },
        orderBy: { periodMonth: "desc" },
      });
      periodMonth = latestRun ? latestRun.periodMonth : currentPeriod(tz);
    }

    const periodStr = periodMonth.toISOString().slice(0, 7);
    const label = periodLabel(periodMonth, tz);

    // 1. Check existing saved run
    const existingRun = await db.payrollRun.findUnique({
      where: {
        tenantId_periodMonth: { tenantId, periodMonth },
      },
      include: {
        lines: {
          include: {
            adjustments: true,
            membership: {
              include: { user: true, role: true },
            },
          },
        },
      },
    });

    const preview = await buildPayrollPreview(session, periodMonth);

    // Active members
    const allMembers = await db.tenantMembership.findMany({
      where: { tenantId, status: "ACTIVE" },
      include: { user: true, role: true },
      orderBy: { createdAt: "asc" },
    });

    if (existingRun) {
      const employees = existingRun.lines.map((line) => ({
        id: line.id,
        membershipId: line.membershipId,
        code: line.membership.employeeCode || "N/A",
        name: line.membership.user.displayName,
        role: line.membership.designation || line.membership.role?.name || "Employee",
        attendanceDays: Number(line.payableDays),
        gross: Number(line.gross),
        deductions: Number(line.deductionTotal),
        net: Number(line.net),
        status: line.status,
        statusReason: line.statusReason,
      }));

      // Include active members not yet in lines as NO_SALARY_STRUCTURE or EXCLUDED
      const existingMemberIds = new Set(existingRun.lines.map((l) => l.membershipId));
      for (const m of allMembers) {
        if (!existingMemberIds.has(m.id)) {
          employees.push({
            id: `unset-${m.id}`,
            membershipId: m.id,
            code: m.employeeCode || "N/A",
            name: m.user.displayName,
            role: m.designation || m.role?.name || "Employee",
            attendanceDays: 0,
            gross: 0,
            deductions: 0,
            net: 0,
            status: "NO_SALARY_STRUCTURE",
            statusReason: "No salary structure configured",
          });
        }
      }

      const totalPresent = existingRun.lines.reduce((sum, l) => sum + Number(l.presentDays), 0);
      const totalLeaves = existingRun.lines.reduce((sum, l) => sum + Number(l.paidLeaveDays), 0);
      const totalUnpaid = existingRun.lines.reduce((sum, l) => sum + Number(l.unpaidDays), 0);

      return NextResponse.json({
        ok: true,
        data: {
          period: label,
          periodCode: periodStr,
          status: existingRun.status === "APPROVED" ? "APPROVED" : "CALCULATED",
          isCalculated: true,
          payableEmployeesCount: existingRun.lines.filter((l) => l.status === "READY").length,
          inputsUsed: {
            period: label,
            daysInPeriod: existingRun.lines[0]?.calendarDays || preview.calendarDays,
            attendanceApprovedDays: totalPresent,
            lossOfPayDays: totalUnpaid,
            paidLeaveDays: totalLeaves,
            workingDaysInMonth: preview.calendarDays,
            latePolicy: "3 lates = 1 unpaid day",
            deductAbsentDays: true,
            rounding: "Half-up to whole rupees",
          },
          calculation: {
            grossEarnings: Number(existingRun.grossTotal),
            totalDeductions: Number(existingRun.deductionTotal),
            netPayable: Number(existingRun.netTotal),
          },
          employees,
        },
      });
    }

    // Run not calculated yet -> show preview
    const employees = preview.lines.map((line) => {
      const member = allMembers.find((m) => m.id === line.membershipId);
      return {
        id: line.membershipId,
        membershipId: line.membershipId,
        code: line.employeeCode || member?.employeeCode || "N/A",
        name: line.name,
        role: member?.designation || member?.role?.name || "Employee",
        attendanceDays: Number(line.result?.payableDays ?? 0),
        gross: Number(line.result?.gross ?? 0),
        deductions: Number(line.result?.deductionTotal ?? 0),
        net: Number(line.result?.net ?? 0),
        status: line.status,
        statusReason: line.statusReason,
      };
    });

    return NextResponse.json({
      ok: true,
      data: {
        period: label,
        periodCode: periodStr,
        status: "NOT_CALCULATED",
        isCalculated: false,
        payableEmployeesCount: preview.lines.filter((l) => l.status === "READY").length,
        inputsUsed: {
          period: label,
          daysInPeriod: preview.calendarDays,
          attendanceApprovedDays: preview.lines.reduce((sum, l) => sum + Number(l.result?.presentDays ?? 0), 0),
          lossOfPayDays: preview.lines.reduce((sum, l) => sum + Number(l.result?.unpaidDays ?? 0), 0),
          paidLeaveDays: preview.lines.reduce((sum, l) => sum + Number(l.result?.paidLeaveDays ?? 0), 0),
          workingDaysInMonth: preview.calendarDays,
          latePolicy: "3 lates = 1 unpaid day",
          deductAbsentDays: true,
          rounding: "Half-up to whole rupees",
        },
        calculation: {
          grossEarnings: preview.grossTotal,
          totalDeductions: preview.deductionTotal,
          netPayable: preview.netTotal,
        },
        employees,
      },
    });
  } catch (err) {
    console.error("[api/v1/payroll GET]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load payroll. Try again." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { action, period, month } = body ?? {};

    const isExport = action === "export";
    if (!isExport && action !== undefined && action !== "calculate" && action !== "recalculate") {
      return NextResponse.json({ ok: false, error: "Unknown payroll action." }, { status: 400 });
    }

    // Export reads salary figures (payroll.view, as /admin/payroll);
    // Calculate writes them (payroll.edit, as calculatePayrollAction).
    const auth = await resolveApiAuth(req, {
      module: "PAYROLL",
      requiredPermission: isExport ? "payroll.view" : "payroll.edit",
    });
    if (!auth.ok) return apiAuthError(auth);

    const session = auth.session;
    const tenantId = session.tenant.id;
    const db = auth.db;
    const tz = session.tenant.timezone || "Asia/Kolkata";

    let periodMonth: Date;
    const targetPeriod = period || month;
    if (typeof targetPeriod === "string" && /^\d{4}-\d{2}$/.test(targetPeriod)) {
      const [y, m] = targetPeriod.split("-").map(Number);
      periodMonth = periodStart(y, m);
    } else {
      periodMonth = currentPeriod(tz);
    }

    const label = periodLabel(periodMonth, tz);
    const periodCode = periodMonth.toISOString().slice(0, 7);

    if (isExport) {
      const run = await db.payrollRun.findUnique({
        where: { tenantId_periodMonth: { tenantId, periodMonth } },
        include: {
          lines: {
            include: {
              membership: { include: { user: true } },
            },
            orderBy: { createdAt: "asc" },
          },
        },
      });

      const headers = [
        "Employee Code",
        "Employee Name",
        "Designation",
        "Present Days",
        "Paid Leaves",
        "Unpaid Days",
        "Late Deduction Days",
        "Payable Days",
        "Gross Salary (INR)",
        "Total Deductions (INR)",
        "Net Payable (INR)",
        "Status",
      ];

      // Only calculated figures — an uncalculated month exports no rows
      // rather than made-up salaries.
      const rows: (string | number)[][] = (run?.lines ?? []).map((line) => [
        line.membership.employeeCode || "N/A",
        line.membership.user.displayName,
        line.membership.designation || "Staff",
        Number(line.presentDays),
        Number(line.paidLeaveDays),
        Number(line.unpaidDays),
        Number(line.lateDeductionDays),
        Number(line.payableDays),
        Number(line.gross),
        Number(line.deductionTotal),
        Number(line.net),
        run!.status,
      ]);

      const filename = `Payroll_Register_${label.replace(/\s+/g, "_")}.csv`;
      const headerLine = headers.map(escapeCsvCell).join(",");
      const bodyLines = rows.map((r) => r.map(escapeCsvCell).join(","));
      const csvContent = [headerLine, ...bodyLines].join("\r\n");

      return NextResponse.json({
        ok: true,
        message: `${label} payroll summary CSV ready.`,
        filename,
        csvContent,
        fileUrl: `/api/v1/payroll/export?period=${periodCode}`,
        data: {
          period: label,
          linesCount: rows.length,
          grossTotal: Number(run?.grossTotal ?? 0),
          netTotal: Number(run?.netTotal ?? 0),
        },
      });
    }

    // Calculate (or recalculate): the web's calculatePayrollAction, step for
    // step — one transaction under the run's row lock, so it can't race an
    // approval or an adjustment (lib/payroll/lock.ts).
    const policyVersion = await getPolicyVersion(tenantId, "payroll");
    // As on the web: overtime past its cut-off, or never finished, is
    // settled before the figures are read (lib/overtime/settle.ts).
    await settleOvertimeQuietly(tenantId, session.tenant.timezone);
    type CalcOutcome =
      | { ok: false; status: number; error: string }
      | { ok: true; gross: number; deductions: number; net: number; payable: number };

    let outcome: CalcOutcome;
    try {
      outcome = await db.$transaction(async (tx): Promise<CalcOutcome> => {
        const existing = await tx.payrollRun.findUnique({
          where: { tenantId_periodMonth: { tenantId, periodMonth } },
          select: { id: true },
        });
        if (existing) {
          const locked = await lockPayrollRun(tx, tenantId, existing.id);
          if (!locked) return { ok: false, status: 409, error: "That payroll month changed. Try again." };
          if (locked.status === "APPROVED") {
            return {
              ok: false,
              status: 400,
              error: `${label} payroll is approved and locked. Add later changes to next month's payroll as an adjustment.`,
            };
          }
        }

        const preview = await buildPayrollPreview(session, periodMonth, tx);
        if (preview.attendanceBlocker) {
          return {
            ok: false,
            status: 400,
            error: `${label} payroll cannot be calculated yet. ${preview.attendanceBlocker} Please review attendance first.`,
          };
        }

        const runData = {
          calculatedAt: new Date(),
          grossTotal: preview.grossTotal,
          deductionTotal: preview.deductionTotal,
          netTotal: preview.netTotal,
          inputsSnapshot: toJson({
            latePolicy: preview.latePolicy,
            policyVersion,
            calendarDays: preview.calendarDays,
            unreviewedExceptions: preview.unreviewedExceptions,
          }),
        };

        const run = existing
          ? await tx.payrollRun.update({ where: { id: existing.id }, data: runData })
          : await tx.payrollRun.create({
              data: { tenantId, periodMonth, status: "DRAFT", ...runData },
            });

        const stored = existing
          ? await tx.payrollLine.findMany({
              where: { runId: run.id, tenantId },
              select: { id: true, membershipId: true, _count: { select: { adjustments: true } } },
            })
          : [];

        const plan = planLineWrites(
          preview.lines.map((l) => lineFigures(l, preview.calendarDays)),
          stored.map((s) => ({
            id: s.id,
            membershipId: s.membershipId,
            adjustmentCount: s._count.adjustments,
          })),
          preview.calendarDays
        );

        if (plan.remove.length > 0) {
          await tx.payrollLine.deleteMany({
            where: { id: { in: plan.remove }, runId: run.id, tenantId },
          });
        }

        for (const line of plan.write) {
          const data = lineData(line);
          await tx.payrollLine.upsert({
            where: { runId_membershipId: { runId: run.id, membershipId: line.membershipId } },
            update: data,
            create: { tenantId, runId: run.id, membershipId: line.membershipId, ...data },
          });
        }

        await recordAuditEvent(
          session,
          {
            action: "payroll.calculated",
            entityType: "payroll_run",
            entityId: run.id,
            after: {
              period: periodCode,
              lines: preview.lines.length,
              removedLines: plan.remove.length,
              netTotal: preview.netTotal,
              policyVersion,
            },
          },
          tx
        );

        return {
          ok: true,
          gross: preview.grossTotal,
          deductions: preview.deductionTotal,
          net: preview.netTotal,
          payable: preview.lines.filter((l) => l.status === "READY").length,
        };
      }, TX);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return NextResponse.json(
          { ok: false, error: `Someone else is calculating ${label} payroll right now. Try again in a moment.` },
          { status: 409 }
        );
      }
      throw error;
    }

    if (!outcome.ok) {
      return NextResponse.json({ ok: false, error: outcome.error }, { status: outcome.status });
    }

    return NextResponse.json({
      ok: true,
      message: `${label} payroll successfully calculated for ${outcome.payable} employee(s).`,
      calculation: {
        grossEarnings: outcome.gross,
        totalDeductions: outcome.deductions,
        netPayable: outcome.net,
        payableEmployeesCount: outcome.payable,
        processedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error("[api/v1/payroll POST]", err);
    return NextResponse.json(
      { ok: false, error: "Payroll calculation failed. Try again." },
      { status: 500 }
    );
  }
}
