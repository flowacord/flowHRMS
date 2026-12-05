import { NextRequest, NextResponse } from "next/server";
import { maskMobile } from "@flowhrms/validation";
import type { AppSession } from "@/lib/auth/types";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";
import { visibleIds } from "@/lib/authz/scope";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";
import {
  effectiveRadiusM,
  isAutoCheckedOut,
  workDateInTimezone,
  workedMinutes,
  workLocationLabel,
  type AttendanceSnapshot,
} from "@/lib/attendance/policy";
import { BUILT_IN_SHIFT } from "@/lib/attendance/shifts";
import { loadAttendancePolicyMeta } from "@/lib/attendance/service";
import { loadTodayOvertime } from "@/lib/overtime/punch";
import { earlierOvertimeDay } from "@/lib/overtime/earlier-day";
import { closedDayStatus, lateMadeUpNote, outsideAreaOverLimit } from "@/lib/overtime/screens";
import { loadWorkPolicy } from "@/lib/overtime/service";

export const dynamic = "force-dynamic";

/** One row of the team roster shown to attendance viewers. */
interface TeamRosterEntry {
  id: string;
  name: string;
  code: string;
  role: string;
  email: string | null | undefined;
  phone: string | null | undefined;
  status: string;
  attendanceStatus: "present" | "late" | "checked_out" | "not_recorded" | "needs_review";
  isCheckedIn: boolean;
  isCheckedOut: boolean;
  isLate: boolean;
  needsReview: boolean;
  reviewStatus: string;
  location: string;
  initials: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  /** The check-out was the company's auto check-out rule, not a tap. */
  autoCheckOut: boolean;
  lateMinutes: number;
  /**
   * Today's minutes outside the work area during the normal shift, only
   * when over the company's limit (overtime spec §6.11); else null.
   */
  outsideAreaMinutes: number | null;
  /** Their overtime requests still waiting for a decision. */
  overtimePending: number;
}

// Times are written on the server, which runs on UTC, so each names the
// company's timezone; a work date is a calendar day kept at UTC midnight.
function formatClockTime(date: Date | null | undefined, timeZone: string): string | null {
  if (!date) return null;
  return new Date(date).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone,
  });
}

function formatDateStr(date: Date, timeZone: string): string {
  return date.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  });
}

import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/** An attendance feature switch, evaluated as the web does (as in ../punch). */
async function featureOn(session: AppSession, feature: string): Promise<boolean> {
  const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
  return evaluateAccess({ session, entitlements, module: "ATTENDANCE", feature }).allowed;
}

/**
 * Mobile Attendance Today (GET /api/v1/attendance/today)
 * Fetches real attendance data, today's punches, branch geofence, shift timings,
 * recent history, and live team roster directly from PostgreSQL.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE" });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const membership = auth.membership;
    const session = auth.session;

    const tenantId = session.tenant.id;
    const membershipId = membership.id;

    // Today on the company's clock, kept at midnight UTC like every work date.
    const tz = session.tenant.timezone;
    const workDate = workDateInTimezone(new Date(), tz);
    const todayIso = workDate.toISOString().split("T")[0];
    const clock = (date?: Date | null) => formatClockTime(date, tz);

    // The one write here: visits the company's auto check-out rule has
    // already ended are closed first, so the day — and, for attendance
    // viewers, the team — isn't shown as still checked in. The whole
    // company for those who see the team, else just the caller.
    await settleAutoCheckOuts({
      tenantId,
      timezone: session.tenant.timezone,
      now: new Date(),
      membershipId: session.permissions.has("attendance.view") ? undefined : membershipId,
    });

    // Otherwise read only: a GET never creates or renames branches or
    // shifts. What is missing is reported with the defaults below.
    // Only their own location is named. Someone without one is told so:
    // this used to show whichever location the database returned first,
    // as if it were theirs (and their check-ins were judged against it).
    const branch = membership.branch;
    const roams =
      !branch &&
      membership.canCheckInAtAnyBranch &&
      (await featureOn(session, "any_branch_check_in"));
    const companyHasLocations =
      Boolean(branch) || (await db.branch.count({ where: { tenantId, isActive: true } })) > 0;
    // The company's location check (the `geofence` feature): switched off,
    // check-ins aren't judged by location and none go for approval for it.
    const locationRequired = await featureOn(session, "geofence");
    const cleanBranchName = workLocationLabel({
      homeName: branch?.name ?? null,
      roaming: Boolean(roams),
      companyHasLocations,
    });

    // Ensure or fetch shift
    let shift = membership.shift;
    if (!shift) {
      shift = await db.shift.findFirst({
        where: { tenantId, isDefault: true },
      });
    }

    // Format shift start & end
    const shiftStartH = Math.floor((shift?.startMinutes ?? BUILT_IN_SHIFT.startMinutes) / 60);
    const shiftStartM = (shift?.startMinutes ?? BUILT_IN_SHIFT.startMinutes) % 60;
    const shiftEndH = Math.floor((shift?.endMinutes ?? BUILT_IN_SHIFT.endMinutes) / 60);
    const shiftEndM = (shift?.endMinutes ?? BUILT_IN_SHIFT.endMinutes) % 60;

    const shiftStartTimeStr = `${String(shiftStartH % 12 || 12).padStart(2, "0")}:${String(shiftStartM).padStart(2, "0")} ${shiftStartH >= 12 ? "PM" : "AM"}`;
    const shiftEndTimeStr = `${String(shiftEndH % 12 || 12).padStart(2, "0")}:${String(shiftEndM).padStart(2, "0")} ${shiftEndH >= 12 ? "PM" : "AM"}`;

    // The company's work settings, read once: overtime, the recent days and
    // the roster use them.
    const workPolicy = await loadWorkPolicy(tenantId);

    // Query today's attendance record for caller
    const recordInclude = {
      punches: { orderBy: { sequence: "asc" as const } },
      branch: true,
    };
    const todayRecord = await db.attendanceRecord.findFirst({
      where: {
        tenantId,
        membershipId,
        workDate,
      },
      include: recordInclude,
    });
    // After midnight, yesterday's day may still own its overtime (its
    // cut-off is still to come, or its overtime is running): the screen
    // shows that day, so the button says "Start overtime" / "Check out" as
    // the check-in tap will treat it (lib/overtime/punch.ts).
    const earlierDay = await earlierOvertimeDay({
      tenantId,
      membershipId,
      timezone: tz,
      today: todayRecord,
      now: new Date(),
      policy: workPolicy,
      geofenceOn: locationRequired,
    });
    const record = earlierDay
      ? ((await db.attendanceRecord.findFirst({
          where: { id: earlierDay.id, tenantId, membershipId },
          include: recordInclude,
        })) ?? todayRecord)
      : todayRecord;

    const isCheckedIn = Boolean(record?.checkInAt && !record?.checkOutAt);
    const isCompleted = Boolean(record?.checkInAt && record?.checkOutAt);

    let attendanceStatus: "PRESENT" | "LATE" | "NOT_RECORDED" = "NOT_RECORDED";
    if (record?.checkInAt) {
      attendanceStatus = (record.lateMinutes > 0) ? "LATE" : "PRESENT";
    }

    // Calculate worked minutes
    let totalWorkedMinutes = 0;
    const punchesList = (record?.punches ?? []).map((p) => {
      const inTime = new Date(p.checkInAt);
      const outTime = p.checkOutAt ? new Date(p.checkOutAt) : null;
      const duration = outTime
        ? Math.max(0, Math.round((outTime.getTime() - inTime.getTime()) / 60000))
        : Math.max(0, Math.round((Date.now() - inTime.getTime()) / 60000));

      // Overtime is its own figure (the overtime request), never counted twice.
      if (p.kind !== "OVERTIME") totalWorkedMinutes += duration;

      return {
        id: p.id,
        sequence: p.sequence,
        kind: p.kind,
        checkInAt: p.checkInAt.toISOString(),
        checkInTime: clock(p.checkInAt),
        checkOutAt: p.checkOutAt?.toISOString() ?? null,
        checkOutTime: clock(p.checkOutAt),
        // The pair the auto check-out rule closed is the one ending the day.
        autoCheckOut:
          record != null &&
          isAutoCheckedOut(record) &&
          p.checkOutAt?.getTime() === record.checkOutAt?.getTime(),
        outcome: p.checkInOutcome,
        distanceM: p.checkInDistanceM,
        accuracyM: p.checkInAccuracyM,
        durationMinutes: duration,
      };
    });

    // Today's overtime and working hours (spec 2026-12-05-overtime §6.12),
    // the same state the web's check-in card shows. The shift recorded
    // with the check-in where kept, as the automatic check-out reads it.
    const fallbackShift = {
      startMinutes: shift?.startMinutes ?? BUILT_IN_SHIFT.startMinutes,
      endMinutes: shift?.endMinutes ?? BUILT_IN_SHIFT.endMinutes,
    };
    const overtime = await loadTodayOvertime({
      tenantId,
      roleKey: session.membership.roleKey,
      geofenceOn: locationRequired,
      timezone: tz,
      record: record
        ? {
            id: record.id,
            checkInAt: record.checkInAt,
            checkOutAt: record.checkOutAt,
            policySnapshot: record.policySnapshot,
            punches: record.punches.map((p) => ({
              checkInAt: p.checkInAt,
              checkOutAt: p.checkOutAt,
              kind: p.kind,
            })),
          }
        : null,
      shift: (record?.policySnapshot as AttendanceSnapshot | null | undefined)?.shift ?? fallbackShift,
      now: new Date(),
      policy: workPolicy,
    });

    // Query last 7 days of attendance history for caller
    const recentRecords = await db.attendanceRecord.findMany({
      where: {
        tenantId,
        membershipId,
      },
      orderBy: { workDate: "desc" },
      take: 7,
      include: { branch: true, punches: { orderBy: { sequence: "asc" } } },
    });

    const history = recentRecords.map((r) => {
      const recDate = new Date(r.workDate);
      let statusStr = "NOT_RECORDED";
      if (r.checkInAt) {
        statusStr = r.lateMinutes > 0 ? "LATE" : "PRESENT";
      }

      // Summed from the day's visits, overtime left out (it is its own figure).
      let durationHours = 0;
      if (r.checkInAt && r.checkOutAt) {
        const closedVisits = r.punches.filter((p) => p.checkOutAt);
        const minutes = closedVisits.length
          ? workedMinutes(
              closedVisits.map((p) => ({ checkInAt: p.checkInAt, checkOutAt: p.checkOutAt, kind: p.kind })),
              new Date(0), // unused: every visit here is closed
            )
          : (new Date(r.checkOutAt).getTime() - new Date(r.checkInAt).getTime()) / 60_000;
        durationHours = Number((minutes / 60).toFixed(1));
      }

      // Full or Short once the day is checked out, when days are counted
      // by hours (overtime spec §6.10); null otherwise.
      const dayStatus = closedDayStatus({
        dayCountedBy: workPolicy.dayCountedBy,
        record: r,
        fallbackShift,
      });

      return {
        id: r.id,
        workDate: r.workDate.toISOString().split("T")[0],
        dateFormatted: formatDateStr(recDate, "UTC"),
        checkInTime: clock(r.checkInAt),
        checkOutTime: clock(r.checkOutAt),
        autoCheckOut: isAutoCheckedOut(r),
        status: statusStr,
        lateMinutes: r.lateMinutes,
        outcome: r.checkInOutcome,
        totalHours: durationHours,
        dayStatus,
        // A late start that was made up: "Late by 30 min — made up …" (§6.12).
        lateNote: lateMadeUpNote(r.lateMinutes, dayStatus),
        branchName: (r.branch?.name || "")
          .replace(/\(placeholder\)/gi, "")
          .replace(/placeholder/gi, "")
          .trim(),
      };
    });

    // Team roster: needs attendance.view, and shows only the caller's team
    // (company-wide roles: everyone) — the web's admin/attendance page.
    // Contact details need employees.view, as on the employee directory.
    const isAdmin = session.permissions.has("attendance.view");
    const showContact = session.permissions.has("employees.view");

    let teamRoster: TeamRosterEntry[] = [];
    let teamMetrics = {
      total: 0,
      present: 0,
      checkedOut: 0,
      late: 0,
      notRecorded: 0,
      needsReview: 0,
    };

    if (isAdmin) {
      const visible = visibleIds(await loadRecordScope(session), membershipId);
      const allMembers = await db.tenantMembership.findMany({
        where: { tenantId, status: "ACTIVE", ...(visible ? { id: { in: visible } } : {}) },
        include: {
          user: true,
          role: true,
          branch: true,
        },
      });

      const todayTeamRecords = await db.attendanceRecord.findMany({
        where: {
          tenantId,
          workDate,
          ...(visible ? { membershipId: { in: visible } } : {}),
        },
        // The time outside the work area is kept with the day's route.
        include: { routeDay: { select: { summary: true } } },
      });

      const recordByMemberId = new Map(
        todayTeamRecords.map((r) => [r.membershipId, r])
      );

      // Overtime still waiting for a decision, any day, for the people
      // listed here (overtime spec §6.12).
      const pendingOvertime = await db.overtimeRequest.groupBy({
        by: ["membershipId"],
        where: { tenantId, status: "PENDING", membershipId: { in: allMembers.map((m) => m.id) } },
        _count: { _all: true },
      });
      const pendingByMemberId = new Map(
        pendingOvertime.map((p) => [p.membershipId, p._count._all])
      );

      teamMetrics = {
        total: allMembers.length,
        present: 0,
        checkedOut: 0,
        late: 0,
        notRecorded: 0,
        needsReview: 0,
      };

      teamRoster = allMembers.map((m) => {
        const memberRecord = recordByMemberId.get(m.id);
        const name = m.user?.displayName || "Employee";
        const initials = name
          .split(" ")
          .map((n) => n[0])
          .join("")
          .toUpperCase()
          .slice(0, 2);

        const isMemberCheckedIn = Boolean(memberRecord?.checkInAt && !memberRecord?.checkOutAt);
        const isMemberCheckedOut = Boolean(memberRecord?.checkInAt && memberRecord?.checkOutAt);
        const isMemberLate = Boolean(memberRecord?.lateMinutes && memberRecord.lateMinutes > 0);
        const isNeedsReview = memberRecord?.reviewStatus === "PENDING";

        // Accurate non-overlapping status counts
        if (isMemberCheckedIn) {
          teamMetrics.present++;
        } else if (isMemberCheckedOut) {
          teamMetrics.checkedOut++;
        } else {
          teamMetrics.notRecorded++;
        }

        if (isMemberLate) {
          teamMetrics.late++;
        }

        if (isNeedsReview) {
          teamMetrics.needsReview++;
        }

        let memberAttendanceStatus: "present" | "late" | "checked_out" | "not_recorded" | "needs_review" = "not_recorded";

        if (isMemberCheckedOut) {
          memberAttendanceStatus = "checked_out";
        } else if (isMemberCheckedIn) {
          memberAttendanceStatus = isMemberLate ? "late" : "present";
        } else {
          memberAttendanceStatus = "not_recorded";
        }

        // Their own location, never the viewer's.
        const memberBranchName = m.branch
          ? m.branch.name.replace(/\(placeholder\)/gi, "").replace(/placeholder/gi, "").trim()
          : m.canCheckInAtAnyBranch
            ? "Any location"
            : "Not set";

        return {
          id: m.id,
          name,
          code: m.employeeCode || `EMP-${m.id.slice(0, 4)}`,
          role: m.role?.name || m.role?.key || "Employee",
          email: showContact ? m.user?.email : undefined,
          phone: showContact ? maskMobile(m.user?.phone) : undefined,
          status: m.status.toLowerCase(),
          attendanceStatus: memberAttendanceStatus,
          isCheckedIn: isMemberCheckedIn,
          isCheckedOut: isMemberCheckedOut,
          isLate: isMemberLate,
          needsReview: isNeedsReview,
          reviewStatus: memberRecord?.reviewStatus || "NONE",
          location: memberBranchName,
          initials,
          checkInTime: clock(memberRecord?.checkInAt),
          checkOutTime: clock(memberRecord?.checkOutAt),
          autoCheckOut: memberRecord ? isAutoCheckedOut(memberRecord) : false,
          lateMinutes: memberRecord?.lateMinutes ?? 0,
          outsideAreaMinutes: outsideAreaOverLimit(
            memberRecord?.routeDay?.summary,
            workPolicy.outsideAlertMinutes,
          ),
          overtimePending: pendingByMemberId.get(m.id) ?? 0,
        };
      });
    }

    return NextResponse.json({
      ok: true,
      data: {
        date: todayIso,
        dateFormatted: formatDateStr(new Date(), tz),
        isCheckedIn,
        isCompleted,
        status: attendanceStatus,
        checkInTime: clock(record?.checkInAt),
        checkOutTime: clock(record?.checkOutAt),
        checkInAt: record?.checkInAt?.toISOString() ?? null,
        checkOutAt: record?.checkOutAt?.toISOString() ?? null,
        autoCheckOut: record ? isAutoCheckedOut(record) : false,
        lateMinutes: record?.lateMinutes ?? 0,
        outcome: record?.checkInOutcome ?? null,
        distanceM: record?.checkInDistanceM ?? null,
        accuracyM: record?.checkInAccuracyM ?? null,
        totalWorkedMinutes,
        punches: punchesList,
        /** Whether check-ins are judged by location at all. */
        locationRequired,
        /** The company has locations but none is theirs (check-ins go for approval). */
        branchMissing: locationRequired && !branch && !roams && companyHasLocations,
        branch: {
          id: branch?.id,
          name: cleanBranchName,
          address: branch?.address || null,
          lat: branch?.lat ?? null,
          lng: branch?.lng ?? null,
          // The radius check-ins are judged by: its own, else the company default.
          radiusM: branch ? effectiveRadiusM(branch.radiusM, (await loadAttendancePolicyMeta(tenantId)).radiusM) : null,
        },
        shift: {
          id: shift?.id,
          name: shift?.name ?? BUILT_IN_SHIFT.name,
          start: shiftStartTimeStr,
          end: shiftEndTimeStr,
          startMinutes: shift?.startMinutes ?? 540,
          endMinutes: shift?.endMinutes ?? 1080,
          graceMinutes: shift?.graceMinutes ?? 15,
        },
        history,
        /** Overtime state, working-hours mode, personal end and day status. */
        overtime,
        isAdmin,
        teamMetrics: isAdmin ? teamMetrics : undefined,
        teamRoster: isAdmin ? teamRoster : undefined,
      },
    });
  } catch (err: unknown) {
    console.error("[API_V1_ATTENDANCE_TODAY]", err);
    return NextResponse.json(
      { ok: false, error: "Attendance could not be loaded. Try again." },
      { status: 500 }
    );
  }
}
