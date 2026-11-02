import { NextRequest, NextResponse } from "next/server";

import { describeAction } from "@/lib/activity-labels";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { visibleIds } from "@/lib/authz/scope";
import { workDateInTimezone } from "@/lib/attendance/policy";

/** "09:30 - 18:30" for a shift held as minutes after midnight. */
function shiftHoursLabel(shift: { startMinutes: number; endMinutes: number }): string {
  const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${hhmm(shift.startMinutes)} - ${hhmm(shift.endMinutes)}`;
}

export const dynamic = "force-dynamic";

// Every time and day here is read on the company's clock: the server runs
// on UTC, so a bare toLocaleTimeString or getDate() would be 5½ hours off.
function formatClockTime(date: Date | null | undefined, timeZone: string): string | null {
  if (!date) return null;
  return new Date(date).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone,
  });
}

function formatShortDate(date: Date, timeZone: string): string {
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone,
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

function formatActivityTime(date: Date, now: Date, timeZone: string): string {
  const d = new Date(date);
  const day = (at: Date) => workDateInTimezone(at, timeZone).getTime();
  const timeStr = formatClockTime(d, timeZone) || "";

  if (day(d) === day(now)) {
    const diffSec = Math.floor((now.getTime() - d.getTime()) / 1000);
    if (diffSec < 60) return "Just now";
    if (diffSec < 3600) {
      const mins = Math.max(1, Math.floor(diffSec / 60));
      return `${mins}m ago`;
    }
    return timeStr;
  }

  if (day(d) === day(now) - DAY_MS) {
    return `Yesterday, ${timeStr}`;
  }

  return `${formatShortDate(d, timeZone)}, ${timeStr}`;
}

import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/**
 * Mobile Dashboard Summary (GET /api/v1/dashboard/summary)
 * Live PostgreSQL data feeding both the Admin Operations Dashboard and Field Employee Mode.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const session = auth.session;
    const membership = auth.membership;
    const tenantId = session.tenant.id;
    const now = new Date();
    const tz = session.tenant.timezone;
    const workDate = workDateInTimezone(now, tz);
    const monthStart = new Date(Date.UTC(workDate.getUTCFullYear(), workDate.getUTCMonth(), 1));
    const clock = (date?: Date | null) => formatClockTime(date, tz);
    const activityTime = (date: Date) => formatActivityTime(date, now, tz);

    // The same rules as the web dashboard (app/(admin)/admin/page.tsx): only
    // enabled modules, and only the people this person may see — an
    // Employee themselves, a Manager their team, company-wide roles everyone
    // (lib/authz/scope.ts).
    const entitlements = await loadEntitlements(tenantId, session.user.id);
    const on = (module: "ATTENDANCE" | "LEAVE" | "TASKS" | "PAYROLL") =>
      evaluateAccess({ session, entitlements, module }).allowed;
    const attendanceOn = on("ATTENDANCE");
    const leaveOn = on("LEAVE");
    const tasksOn = on("TASKS");
    const payrollOn = on("PAYROLL") && session.permissions.has("payroll.view");
    const activityOn = evaluateAccess({
      session,
      entitlements,
      module: "EMPLOYEES",
      permission: "audit.view",
    }).allowed;

    const visible = visibleIds(await loadRecordScope(session), session.membership.id);
    const inView = visible ? { membershipId: { in: visible } } : {};

    // Run parallel live queries across PostgreSQL tables
    const [
      allMembers,
      todayRecords,
      pendingLeaves,
      tenantTasks,
      myMonthAttendance,
      recentAudits,
    ] = await Promise.all([
      db.tenantMembership.findMany({
        where: { tenantId, status: "ACTIVE", ...(visible ? { id: { in: visible } } : {}) },
        include: { user: true, role: true, branch: true },
      }),
      attendanceOn
        ? db.attendanceRecord.findMany({
            where: { tenantId, workDate, ...inView },
            include: { punches: { orderBy: { sequence: "asc" } }, branch: true },
          })
        : [],
      leaveOn
        ? db.leaveRequest.findMany({
            where: { tenantId, status: "PENDING", ...inView },
            include: { membership: { include: { user: true } } },
            orderBy: { createdAt: "desc" },
          })
        : [],
      tasksOn
        ? db.task.findMany({
            where: {
              tenantId,
              ...(visible
                ? { OR: [{ assigneeId: { in: visible } }, { createdById: session.membership.id }] }
                : {}),
            },
            include: { assignee: { include: { user: true } } },
            orderBy: { createdAt: "desc" },
            take: 20,
          })
        : [],
      attendanceOn
        ? db.attendanceRecord.findMany({
            where: {
              tenantId,
              membershipId: membership.id,
              workDate: { gte: monthStart },
            },
          })
        : [],
      // The activity log needs audit.view, as on the web dashboard.
      activityOn
        ? db.auditEvent
            .findMany({
              where: {
                tenantId,
                ...(visible ? { actor: { memberships: { some: { id: { in: visible } } } } } : {}),
              },
              include: { actor: true },
              orderBy: { createdAt: "desc" },
              take: 10,
            })
            .catch(() => [])
        : [],
    ]);

    // Active Employees & Today's Attendance Metrics
    const totalEmployees = allMembers.length;
    const presentToday = todayRecords.filter((r) => r.checkInAt && !r.checkOutAt).length;
    const checkedOutToday = todayRecords.filter((r) => r.checkInAt && r.checkOutAt).length;
    const lateToday = todayRecords.filter((r) => r.lateMinutes > 0).length;
    const exceptionsToday = todayRecords.filter((r) => r.reviewStatus === "PENDING");

    // Tasks counts
    const activeTasks = tenantTasks.filter((t) => t.status !== "COMPLETED");
    const myTasks = tenantTasks.filter((t) => t.assigneeId === membership.id);
    const myPendingTasks = myTasks.filter((t) => t.status !== "COMPLETED");

    // Current caller's attendance today
    const myTodayRecord = todayRecords.find((r) => r.membershipId === membership.id);
    const myIsCheckedIn = Boolean(myTodayRecord?.checkInAt && !myTodayRecord?.checkOutAt);
    const myCheckInTime = clock(myTodayRecord?.checkInAt);
    const myCheckOutTime = clock(myTodayRecord?.checkOutAt);

    // Days present this month for the caller
    const myDaysPresentThisMonth = myMonthAttendance.filter((r) => Boolean(r.checkInAt)).length;
    // Compute total working days so far this month (Mon-Sat)
    let totalWorkingDaysSoFar = 0;
    const curDay = workDate.getUTCDate();
    for (let d = 1; d <= curDay; d++) {
      const checkDate = new Date(Date.UTC(workDate.getUTCFullYear(), workDate.getUTCMonth(), d));
      if (checkDate.getUTCDay() !== 0) {
        // Exclude Sundays
        totalWorkingDaysSoFar++;
      }
    }
    const daysPresentRatio = `${myDaysPresentThisMonth}/${Math.max(1, totalWorkingDaysSoFar)}`;

    // Build Cluster Peer Check-in Feed from live check-in records
    const memberMap = new Map(allMembers.map((m) => [m.id, m]));
    const clusterPeers = todayRecords
      .filter((r) => r.checkInAt)
      .map((r) => {
        const member = memberMap.get(r.membershipId);
        const name = member?.user?.displayName || member?.user?.email?.split("@")[0] || "Employee";
        const branchName = r.branch?.name || member?.branch?.name || "";
        return {
          id: r.id,
          name,
          location: `${branchName} Check-in`,
          time: clock(r.checkInAt) || "",
          isOnline: Boolean(r.checkInAt && !r.checkOutAt),
        };
      });

    // Build Recent Activity Feed from real DB logs, sorted strictly chronologically (newest first)
    const recentActivity: Array<{
      id: string;
      title: string;
      description: string;
      time: string;
      timestamp: string;
      rawTimestamp: number;
      type: "ATTENDANCE" | "LEAVE" | "TASK" | "SYSTEM";
    }> = [];

    // 1. Attendance check-ins and check-outs from today
    for (const r of todayRecords) {
      const member = memberMap.get(r.membershipId);
      const name = member?.user?.displayName || member?.user?.email?.split("@")[0] || "Employee";

      if (r.checkInAt) {
        const inDate = new Date(r.checkInAt);
        recentActivity.push({
          id: `act-in-${r.id}`,
          title: "Shift Check-In",
          description: `${name} punched in (${r.reviewStatus === "PENDING" ? "Outside geofence - Needs Review" : "Verified"})`,
          time: activityTime(inDate),
          timestamp: inDate.toISOString(),
          rawTimestamp: inDate.getTime(),
          type: "ATTENDANCE",
        });
      }
      if (r.checkOutAt) {
        const outDate = new Date(r.checkOutAt);
        recentActivity.push({
          id: `act-out-${r.id}`,
          title: "Shift Check-Out",
          description: `${name} clocked out. Shift completed.`,
          time: activityTime(outDate),
          timestamp: outDate.toISOString(),
          rawTimestamp: outDate.getTime(),
          type: "ATTENDANCE",
        });
      }
    }

    // 2. Recent leave requests
    for (const l of pendingLeaves) {
      const name = l.membership?.user?.displayName || l.membership?.user?.email?.split("@")[0] || "Employee";
      const lDate = new Date(l.createdAt);
      recentActivity.push({
        id: `act-leave-${l.id}`,
        title: "Leave Requested",
        description: `${name} submitted ${l.type.toLowerCase().replace("_", " ")} leave request (${l.reason || "No reason"})`,
        time: activityTime(lDate),
        timestamp: lDate.toISOString(),
        rawTimestamp: lDate.getTime(),
        type: "LEAVE",
      });
    }

    // 3. Recent tasks
    for (const t of tenantTasks.slice(0, 5)) {
      const assigneeName = t.assignee?.user?.displayName || t.assignee?.user?.email?.split("@")[0] || "Team Member";
      const tDate = new Date(t.createdAt);
      recentActivity.push({
        id: `act-task-${t.id}`,
        title: t.status === "COMPLETED" ? "Task Completed" : "Task Assigned",
        description: `${t.title} · Assigned to ${assigneeName}`,
        time: activityTime(tDate),
        timestamp: tDate.toISOString(),
        rawTimestamp: tDate.getTime(),
        type: "TASK",
      });
    }

    // 4. System Audit Events (skip punch duplicates already covered by attendance records)
    for (const a of recentAudits) {
      if (a.action.startsWith("attendance.")) continue;
      const aDate = new Date(a.createdAt);
      const actorName = a.actor?.displayName || (a.actorUserId ? "Admin" : "System");
      const title = describeAction(a.action);
      recentActivity.push({
        id: `act-audit-${a.id}`,
        title,
        description: `${title} by ${actorName}${a.reason ? ` · ${a.reason}` : ""}`,
        time: activityTime(aDate),
        timestamp: aDate.toISOString(),
        rawTimestamp: aDate.getTime(),
        type: "SYSTEM",
      });
    }

    // 5. Strict Chronological Sort: Newest first (descending by timestamp)
    recentActivity.sort((a, b) => b.rawTimestamp - a.rawTimestamp);

    // Format Exceptions items for Admin
    const exceptionsItems = exceptionsToday.map((r) => {
      const member = memberMap.get(r.membershipId);
      return {
        id: r.id,
        membershipId: r.membershipId,
        name: member?.user?.displayName || member?.user?.email?.split("@")[0] || "Employee",
        role: member?.role?.name || "Staff",
        checkInTime: clock(r.checkInAt) || "--",
        reason: r.checkInReason || "Punched outside branch geofence perimeter",
        distanceM: r.checkInDistanceM || 0,
      };
    });

    const monthName = workDate.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
    const yearNumber = workDate.getUTCFullYear();
    const periodStr = `${monthName} ${yearNumber}`;

    return NextResponse.json({
      ok: true,
      data: {
        pulse: {
          totalEmployees,
          presentToday,
          checkedOutToday,
          lateToday,
          pendingLeave: pendingLeaves.length,
          activeTasksCount: activeTasks.length,
          exceptionsCount: exceptionsToday.length,
        },
        exceptionsReview: {
          pendingCount: exceptionsToday.length,
          items: exceptionsItems,
          message:
            exceptionsToday.length === 0
              ? "All shift check-ins and locations are clear across hubs."
              : `${exceptionsToday.length} check-in exception(s) require review.`,
        },
        // Payroll figures only for those who may see payroll (payroll.view).
        payrollPreview: payrollOn
          ? {
              period: periodStr,
              status: "READY",
              payableEmployees: totalEmployees,
              description: `${totalEmployees} employees payable.`,
            }
          : {
              period: periodStr,
              status: "UNAVAILABLE",
              payableEmployees: 0,
              description: "",
            },
        clusterPeers,
        recentActivity: recentActivity.slice(0, 10),
        mySummary: {
          isCheckedIn: myIsCheckedIn,
          checkInTime: myCheckInTime,
          checkOutTime: myCheckOutTime,
          shiftName: membership.shift?.name || "",
          // The person's own shift; the Attendance screen shows the company default.
          shiftHours: membership.shift ? shiftHoursLabel(membership.shift) : "",
          daysPresentThisMonth: myDaysPresentThisMonth,
          daysPresentRatio,
          totalWorkingDaysSoFar,
          totalTasks: myTasks.length,
          pendingTasks: myPendingTasks.length,
        },
      },
    });
  } catch (err) {
    console.error("[api/v1/dashboard/summary]", err);
    return NextResponse.json(
      { ok: false, error: "Couldn't load the dashboard. Try again." },
      { status: 500 }
    );
  }
}
