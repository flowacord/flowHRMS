import { NextRequest, NextResponse } from "next/server";
import { isoDate } from "@flowhrms/validation";
import type { ModuleKey } from "@/lib/catalog";
import type { AppSession } from "@/lib/auth/types";
import { escapeCsvCell } from "@/lib/csv";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { visibleIds } from "@/lib/authz/scope";
import { recordAuditEvent } from "@/lib/audit";
import { workDateInTimezone } from "@/lib/attendance/policy";

export const dynamic = "force-dynamic";

// The server runs on UTC: a time, or the day a moment fell on, is read on
// the company's clock. Work, leave and due dates are calendar days already.
function formatClockTime(date: Date | null | undefined, timeZone: string): string | null {
  if (!date) return null;
  return new Date(date).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone,
  });
}

function formatDateIso(date?: Date | null): string {
  if (!date) return "";
  return new Date(date).toISOString().split("T")[0];
}

/** The calendar day a moment fell on in `timeZone`, as YYYY-MM-DD. */
function formatDayIn(date: Date | null | undefined, timeZone: string): string {
  if (!date) return "";
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(date);
}

/** Which modules are on for this person — the daily report shows only those. */
async function moduleSwitch(session: AppSession) {
  const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
  return (module: ModuleKey) => evaluateAccess({ session, entitlements, module }).allowed;
}

/**
 * Mobile Reports & Exports API (GET & POST /api/v1/reports)
 * Wired to live PostgreSQL database.
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const type = searchParams.get("type");
    const dateParam = searchParams.get("date");

    if (type === "daily") {
      // Same guard as /admin/daily-report (app/(admin)/admin/daily-report/page.tsx).
      const auth = await resolveApiAuth(req, { module: "DAILY_REPORTING", requiredPermission: "reports.view" });
      if (!auth.ok) return apiAuthError(auth);
      const session = auth.session;
      const tenantId = session.tenant.id;
      const db = auth.db;
      const on = await moduleSwitch(session);

      let targetDate = workDateInTimezone(new Date(), session.tenant.timezone);
      // A real calendar date only (@flowhrms/validation isoDate); otherwise today.
      if (dateParam && isoDate.safeParse(dateParam).success) {
        targetDate = new Date(`${dateParam}T00:00:00.000Z`);
      }

      // A Manager's report covers their team and themselves (lib/authz/scope.ts).
      const visible = visibleIds(await loadRecordScope(session), session.membership.id);
      const inView = visible ? { membershipId: { in: visible } } : {};

      const dayStart = new Date(targetDate);
      dayStart.setUTCHours(0, 0, 0, 0);

      const dayEnd = new Date(targetDate);
      dayEnd.setUTCHours(23, 59, 59, 999);

      // Query live PostgreSQL tables
      const [memberships, attendanceRecords, pendingLeaves, tasks] = await Promise.all([
        db.tenantMembership.findMany({
          where: { tenantId, status: "ACTIVE", ...(visible ? { id: { in: visible } } : {}) },
          include: {
            user: true,
            role: true,
            department: true,
            designationRef: true,
            branch: true,
          },
          orderBy: [{ user: { displayName: "asc" } }],
        }),
        on("ATTENDANCE")
          ? db.attendanceRecord.findMany({
              where: {
                tenantId,
                workDate: { gte: dayStart, lte: dayEnd },
                ...inView,
              },
              select: {
                membershipId: true,
                checkInAt: true,
                checkOutAt: true,
                lateMinutes: true,
                reviewStatus: true,
              },
            })
          : [],
        on("LEAVE")
          ? db.leaveRequest.count({
              where: { tenantId, status: "PENDING", ...inView },
            })
          : 0,
        on("TASKS")
          ? db.task.findMany({
              where: {
                tenantId,
                ...(visible
                  ? { OR: [{ assigneeId: { in: visible } }, { createdById: session.membership.id }] }
                  : {}),
              },
              select: { status: true },
            })
          : [],
      ]);

      const attendanceMap = new Map(
        attendanceRecords.map((ar) => [ar.membershipId, ar])
      );

      const totalEmployees = memberships.length;
      let presentCount = 0;
      let lateCount = 0;
      let exceptionsCount = 0;

      const roster = memberships.map((m) => {
        const record = attendanceMap.get(m.id);
        const isCheckedIn = Boolean(record?.checkInAt && !record?.checkOutAt);
        const isCheckedOut = Boolean(record?.checkOutAt);
        const isLate = (record?.lateMinutes ?? 0) > 0;
        const needsReview = record?.reviewStatus === "PENDING";

        if (isCheckedIn || isCheckedOut) {
          presentCount++;
        }
        if (isLate) {
          lateCount++;
        }
        if (needsReview) {
          exceptionsCount++;
        }

        let status: "PRESENT" | "CHECKED_OUT" | "LATE" | "ABSENT" = "ABSENT";
        if (isCheckedOut) status = "CHECKED_OUT";
        else if (isLate) status = "LATE";
        else if (isCheckedIn) status = "PRESENT";

        return {
          id: m.id,
          name: m.user.displayName,
          email: m.user.email,
          employeeCode: m.employeeCode,
          role: m.role?.name || "Employee",
          department: m.department?.name || null,
          designation: m.designationRef?.name || m.designation || null,
          status,
          checkInTime: formatClockTime(record?.checkInAt, session.tenant.timezone),
          checkOutTime: formatClockTime(record?.checkOutAt, session.tenant.timezone),
          lateMinutes: record?.lateMinutes || 0,
          needsReview,
        };
      });

      const presentRate =
        totalEmployees > 0 ? Math.round((presentCount / totalEmployees) * 100) : 0;
      const tasksCompleted = tasks.filter((t) => t.status === "COMPLETED").length;
      const tasksOpen = tasks.filter((t) => t.status !== "COMPLETED").length;

      return NextResponse.json({
        ok: true,
        data: {
          date: targetDate.toISOString().split("T")[0],
          formattedDate: targetDate.toLocaleDateString("en-IN", {
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          }),
          totalEmployees,
          presentCount,
          presentRate,
          lateCount,
          exceptionsCount,
          leaveCount: pendingLeaves,
          tasksCompleted,
          tasksOpen,
          roster,
        },
      });
    }

    // Default: recent exports — the same list /admin/reports shows
    // (app/(admin)/admin/reports/page.tsx), from the activity log.
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: "reports.view" });
    if (!auth.ok) return apiAuthError(auth);
    const events = await auth.db.auditEvent.findMany({
      where: { tenantId: auth.session.tenant.id, action: "report.exported" },
      orderBy: { createdAt: "desc" },
      take: 5,
    });

    return NextResponse.json({
      ok: true,
      data: {
        recentExports: events.map((event) => {
          const meta = (event.metadata ?? {}) as { type?: string; filename?: string; rows?: number };
          return {
            id: event.id,
            name: meta.filename ?? `${meta.type ?? "Report"}.csv`,
            generatedAt: event.createdAt.toLocaleString("en-IN", {
              day: "2-digit",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
              timeZone: auth.session.tenant.timezone,
            }),
            size: "—",
            recordsCount: Number(meta.rows ?? 0),
            format: "CSV",
          };
        }),
      },
    });
  } catch (err) {
    console.error("[api/v1/reports GET]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load reports. Try again." }, { status: 500 });
  }
}

/**
 * Generate Real CSV from Live PostgreSQL Database (POST /api/v1/reports)
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { action, reportType } = body ?? {};

    if (action === "share-daily") {
      const auth = await resolveApiAuth(req, { module: "DAILY_REPORTING", requiredPermission: "reports.view" });
      if (!auth.ok) return apiAuthError(auth);
      return NextResponse.json({
        ok: true,
        message: "Daily Pulse summary prepared for dispatch.",
      });
    }

    const typeKey = String(reportType || "attendance").toLowerCase();
    const kind = typeKey.includes("attend")
      ? "attendance"
      : typeKey.includes("employ") || typeKey.includes("staff")
        ? "employees"
        : typeKey.includes("leave")
          ? "leave"
          : typeKey.includes("task")
            ? "tasks"
            : "other";
    const moduleForKind: Record<typeof kind, ModuleKey> = {
      attendance: "ATTENDANCE",
      employees: "EMPLOYEES",
      leave: "LEAVE",
      tasks: "TASKS",
      other: "EMPLOYEES",
    };

    // Exporting is sensitive: reports.export in the report's own module, as
    // the web's exportReportAction (lib/reports/actions.ts).
    const auth = await resolveApiAuth(req, { module: moduleForKind[kind], requiredPermission: "reports.export" });
    if (!auth.ok) return apiAuthError(auth);
    const session = auth.session;
    const tenantId = session.tenant.id;
    const db = auth.db;

    if (kind === "employees" && !session.permissions.has("employees.view")) {
      return NextResponse.json(
        { ok: false, code: "FORBIDDEN", error: "You don't have access to the employee directory." },
        { status: 403 }
      );
    }

    // An export holds no more than its maker can see (lib/authz/scope.ts).
    const visible = visibleIds(await loadRecordScope(session), session.membership.id);
    const inView = visible ? { membershipId: { in: visible } } : {};
    const now = new Date();
    const dateStamp = formatDayIn(now, session.tenant.timezone);

    let filename = `FlowHRMS_${reportType || "Report"}_${dateStamp}.csv`;
    let headers: string[] = [];
    let rows: (string | null | undefined)[][] = [];

    if (kind === "attendance") {
      filename = `FlowHRMS_Attendance_Register_${dateStamp}.csv`;
      headers = [
        "Work Date",
        "Employee Code",
        "Full Name",
        "Email",
        "Role",
        "Check In",
        "Check Out",
        "Late Minutes",
        "Review Status",
      ];

      const records = await db.attendanceRecord.findMany({
        where: { tenantId, ...inView },
        include: {
          membership: { include: { user: true, role: true } },
        },
        orderBy: { workDate: "desc" },
        take: 500,
      });

      rows = records.map((r) => [
        formatDateIso(r.workDate),
        r.membership.employeeCode,
        r.membership.user.displayName,
        r.membership.user.email || "",
        r.membership.role?.name || "Employee",
        formatClockTime(r.checkInAt, session.tenant.timezone) || "Not In",
        formatClockTime(r.checkOutAt, session.tenant.timezone) || "Not Out",
        String(r.lateMinutes || 0),
        r.reviewStatus,
      ]);
    } else if (kind === "employees") {
      filename = `FlowHRMS_Employees_Directory_${dateStamp}.csv`;
      headers = [
        "Employee Code",
        "Full Name",
        "Email",
        "Role",
        "Designation",
        "Department",
        "Branch",
        "Status",
        "Joined Date",
      ];

      const members = await db.tenantMembership.findMany({
        where: { tenantId, ...(visible ? { id: { in: visible } } : {}) },
        include: {
          user: true,
          role: true,
          department: true,
          designationRef: true,
          branch: true,
        },
        orderBy: [{ createdAt: "asc" }],
      });

      rows = members.map((m) => [
        m.employeeCode,
        m.user.displayName,
        m.user.email || "",
        m.role?.name || "Employee",
        m.designationRef?.name || m.designation || "Staff",
        m.department?.name || "Main",
        m.branch?.name || "HQ",
        m.status,
        formatDayIn(m.createdAt, session.tenant.timezone),
      ]);
    } else if (kind === "leave") {
      filename = `FlowHRMS_Leaves_Register_${dateStamp}.csv`;
      headers = [
        "Request ID",
        "Employee Code",
        "Full Name",
        "Leave Type",
        "Start Date",
        "End Date",
        "Days",
        "Reason",
        "Status",
        "Requested At",
      ];

      const leaves = await db.leaveRequest.findMany({
        where: { tenantId, ...inView },
        include: {
          membership: { include: { user: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 500,
      });

      rows = leaves.map((l) => {
        const durationDays = (l.unpaidDays && l.unpaidDays > 0)
          ? l.unpaidDays
          : (l.type === "HALF_DAY" ? 0.5 : Math.max(1, Math.ceil((new Date(l.endDate).getTime() - new Date(l.startDate).getTime()) / (1000 * 60 * 60 * 24)) + 1));
        const leaveTypeStr = l.type === "FULL_DAY" ? "Full Day" : l.type === "HALF_DAY" ? "Half Day" : "Emergency";

        return [
          l.id,
          l.membership.employeeCode,
          l.membership.user.displayName,
          leaveTypeStr,
          formatDateIso(l.startDate),
          formatDateIso(l.endDate),
          String(durationDays),
          l.reason || "N/A",
          l.status,
          formatDayIn(l.createdAt, session.tenant.timezone),
        ];
      });
    } else if (kind === "tasks") {
      filename = `FlowHRMS_Tasks_Register_${dateStamp}.csv`;
      headers = [
        "Task ID",
        "Task Title",
        "Assignee Code",
        "Assignee Name",
        "Status",
        "Priority",
        "Due Date",
        "Created At",
      ];

      const tasks = await db.task.findMany({
        where: {
          tenantId,
          ...(visible
            ? { OR: [{ assigneeId: { in: visible } }, { createdById: session.membership.id }] }
            : {}),
        },
        include: {
          assignee: { include: { user: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 500,
      });

      rows = tasks.map((t) => [
        t.id,
        t.title,
        t.assignee?.employeeCode || "Unassigned",
        t.assignee?.user.displayName || "Unassigned",
        t.status,
        t.priority || "NORMAL",
        formatDateIso(t.dueDate),
        formatDayIn(t.createdAt, session.tenant.timezone),
      ]);
    } else {
      // Fallback: general snapshot
      filename = `FlowHRMS_Snapshot_${dateStamp}.csv`;
      headers = ["Record ID", "Module", "Created At"];
      rows = [["1", reportType || "General", dateStamp]];
    }

    // Build standard CSV with CRLF lines and escaped quotes
    const headerLine = headers.map(escapeCsvCell).join(",");
    const bodyLines = rows.map((r) => r.map(escapeCsvCell).join(","));
    const csvContent = [headerLine, ...bodyLines].join("\r\n");

    const sizeKb = Math.max(1, Math.round((csvContent.length / 1024) * 10) / 10);

    // Exports are recorded — who exported what, and when (Constitution §7).
    await recordAuditEvent(session, {
      action: "report.exported",
      entityType: "report",
      entityId: kind,
      metadata: { type: kind, rows: rows.length, filename, source: "mobile" },
    });

    return NextResponse.json({
      ok: true,
      message: `Export "${filename}" generated with ${rows.length} records.`,
      filename,
      csvContent,
      recordsCount: rows.length,
      exportItem: {
        id: `exp-${Date.now()}`,
        name: filename,
        generatedAt: "Just now",
        size: `${sizeKb} KB`,
        recordsCount: rows.length,
        format: "CSV",
      },
    });
  } catch (err) {
    console.error("[api/v1/reports POST]", err);
    return NextResponse.json({ ok: false, error: "Export generation failed. Try again." }, { status: 500 });
  }
}
