import { NextRequest, NextResponse } from "next/server";
import { getPolicy, setPolicy, getPolicyVersion } from "@/lib/policies";
import { isDateKey, MAX_HOLIDAYS, normaliseWorkCalendar } from "@/lib/attendance/calendar";
import { MAX_AUTO_CHECK_OUT_DELAY_MINUTES, type AutoCheckOutPolicy } from "@/lib/attendance/policy";
import {
  LAST_CHECK_OUT_MAX_MINUTES,
  OUTSIDE_ALERT_MAX_MINUTES,
  OVERTIME_MINIMUM_MAX_MINUTES,
  OVERTIME_RATE_MAX,
  OVERTIME_REMINDER_MAX_MINUTES,
  OVERTIME_REMINDER_MIN_MINUTES,
  mergeAttendancePolicy,
  readWorkPolicy,
  attendanceSaveRefusal,
  type AttendancePolicyPatch,
} from "@/lib/overtime/policy";
import { geofenceIsOn } from "@/lib/overtime/geofence";
import { attendanceSaveContext } from "@/lib/overtime/settings-guard";
import { recordAuditEvent } from "@/lib/audit";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";

export const dynamic = "force-dynamic";

interface AttendancePolicy extends AutoCheckOutPolicy {
  graceMinutes: number;
  radiusM: number;
  requireReasonOutsideArea: boolean;
}

interface WorkCalendarPolicy {
  weeklyOffDays: number[];
  holidays: { date: string; name: string }[];
}

interface LatePayrollPolicy {
  latesPerDeductedDay: number;
  deductAbsentDays: boolean;
}

const DEFAULT_ATTENDANCE: AttendancePolicy = {
  graceMinutes: 10,
  radiusM: 300,
  requireReasonOutsideArea: true,
};

const DEFAULT_CALENDAR: WorkCalendarPolicy = {
  weeklyOffDays: [0], // Sunday
  holidays: [],
};

const DEFAULT_PAYROLL: LatePayrollPolicy = {
  latesPerDeductedDay: 3,
  deductAbsentDays: true,
};

function minutesToTimeString(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const ampm = h >= 12 ? "PM" : "AM";
  const displayH = h % 12 || 12;
  return `${String(displayH).padStart(2, "0")}:${String(m).padStart(2, "0")} ${ampm}`;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/**
 * Attendance & Shift Rules API (GET & PUT /api/v1/attendance/rules)
 * The web's settings page (admin/settings/attendance) needs policy.edit to
 * open, so reading the rules — branch coordinates included — does too.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE", requiredPermission: "policy.edit" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const tenantId = auth.session.tenant.id;

    // 1. Fetch live shifts
    const shifts = await db.shift.findMany({
      where: { tenantId },
      orderBy: { startMinutes: "asc" },
    });

    // 2. Fetch live branches
    const branches = await db.branch.findMany({
      where: { tenantId, isActive: true },
      orderBy: { createdAt: "asc" },
    });

    // 3. Fetch versioned policies
    const [attendancePolicyRaw, workCalendarRaw, payrollPolicyRaw, attendanceVersion, geofenceOn] =
      await Promise.all([
        getPolicy<AttendancePolicy>(tenantId, "attendance").catch(() => null),
        getPolicy<WorkCalendarPolicy>(tenantId, "work_calendar").catch(() => null),
        getPolicy<LatePayrollPolicy>(tenantId, "payroll").catch(() => null),
        getPolicyVersion(tenantId, "attendance").catch(() => 1),
        // The phone's settings card says overtime needs it, as the web's does.
        geofenceIsOn(auth.session),
      ]);

    const attendancePolicy = attendancePolicyRaw || DEFAULT_ATTENDANCE;
    const workCalendar = workCalendarRaw || DEFAULT_CALENDAR;
    const payrollPolicy = payrollPolicyRaw || DEFAULT_PAYROLL;

    const defaultShift = shifts.find((s) => s.isDefault) || shifts[0] || {
      id: "default",
      name: "General shift",
      startMinutes: 570,
      endMinutes: 1110,
      graceMinutes: attendancePolicy.graceMinutes || 10,
      isDefault: true,
    };

    const work = readWorkPolicy(attendancePolicyRaw);
    const weeklyOffStrings = workCalendar.weeklyOffDays.map((d) => DAY_NAMES[d] || "Sunday");

    return NextResponse.json({
      ok: true,
      data: {
        version: attendanceVersion || 1,
        shift: {
          id: defaultShift.id,
          name: defaultShift.name,
          startMinutes: defaultShift.startMinutes,
          endMinutes: defaultShift.endMinutes,
          startFormatted: minutesToTimeString(defaultShift.startMinutes),
          endFormatted: minutesToTimeString(defaultShift.endMinutes),
          graceMinutes: defaultShift.graceMinutes,
        },
        allShifts: shifts.map((s) => ({
          id: s.id,
          name: s.name,
          startFormatted: minutesToTimeString(s.startMinutes),
          endFormatted: minutesToTimeString(s.endMinutes),
          graceMinutes: s.graceMinutes,
          isDefault: s.isDefault,
        })),
        weeklyOff: weeklyOffStrings,
        weeklyOffDays: workCalendar.weeklyOffDays,
        gracePeriodMinutes: defaultShift.graceMinutes || attendancePolicy.graceMinutes || 10,
        latePenaltyDays: payrollPolicy.latesPerDeductedDay || 3,
        geofenceRadiusMeters: attendancePolicy.radiusM || 300,
        requireReasonOutsideArea: attendancePolicy.requireReasonOutsideArea ?? true,
        autoCheckOut: attendancePolicy.autoCheckOut ?? false,
        autoCheckOutAfterMinutes: attendancePolicy.autoCheckOutAfterMinutes ?? 0,
        lastCheckOutMinutes: work.lastCheckOutMinutes,
        dayCountedBy: work.dayCountedBy,
        overtimeEnabled: work.overtimeEnabled,
        overtimeMinimumMinutes: work.overtimeMinimumMinutes,
        overtimeReminderMinutes: work.overtimeReminderMinutes,
        overtimeRatePerHour: work.overtimeRatePerHour,
        outsideAlertMinutes: work.outsideAlertMinutes,
        geofenceOn,
        branches: branches.map((b) => ({
          id: b.id,
          name: b.name,
          address: b.address || "Permitted work zone",
          radiusM: b.radiusM || attendancePolicy.radiusM || 300,
          lat: b.lat,
          lng: b.lng,
        })),
      },
    });
  } catch (err: unknown) {
    console.error("[API_V1_ATTENDANCE_RULES_GET]", err);
    return NextResponse.json(
      { ok: false, error: "The rules could not be loaded. Try again." },
      { status: 500 }
    );
  }
}


/** Minutes past midnight from a number or "09:30 AM" / "18:30"; null when unreadable. */
function readMinutes(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value !== "string") return null;
  const match = value.trim().toUpperCase().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/);
  if (!match) return null;
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  if (m > 59 || h > 23 || (match[3] && (h < 1 || h > 12))) return null;
  if (match[3] === "PM" && h < 12) h += 12;
  if (match[3] === "AM" && h === 12) h = 0;
  return h * 60 + m;
}

/** An integer from a number or numeric string within [min, max]; null otherwise. */
function readInt(value: unknown, min: number, max: number): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function bad(error: string) {
  return NextResponse.json({ ok: false, error }, { status: 400 });
}

/**
 * PUT /api/v1/attendance/rules
 * Saves the default shift, attendance policy, weekly offs (and holidays only
 * when the request sends them) and the late rule — each with the same
 * permission, limits and audit as its web action in lib/policies/actions.ts
 * (saveShiftAction, saveAttendancePolicyAction, saveWorkCalendarAction,
 * savePayrollPolicyAction).
 */
export async function PUT(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE", requiredPermission: "policy.edit" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const userId = session.user.id;

    const body = await req.json().catch(() => ({}));
    const {
      shiftStart,
      shiftEnd,
      gracePeriodMinutes,
      weeklyOff,
      weeklyOffDays: incomingOffDays,
      latePenaltyDays,
      geofenceRadiusMeters,
      shiftName,
      holidays,
      autoCheckOut,
      autoCheckOutAfterMinutes,
      lastCheckOutMinutes,
      dayCountedBy,
      overtimeEnabled,
      overtimeMinimumMinutes,
      overtimeReminderMinutes,
      overtimeRatePerHour,
      outsideAlertMinutes,
    } = body;

    const [currentAttendance, currentCalendar, currentPayroll, existingDefaultShift] = await Promise.all([
      getPolicy<AttendancePolicy>(tenantId, "attendance"),
      getPolicy<WorkCalendarPolicy>(tenantId, "work_calendar"),
      getPolicy<LatePayrollPolicy>(tenantId, "payroll"),
      db.shift.findFirst({ where: { tenantId, isDefault: true } }),
    ]);

    // ---- Validate everything before writing anything ----------------------
    const startMinutes = readMinutes(shiftStart);
    const endMinutes = readMinutes(shiftEnd);
    if (startMinutes == null || startMinutes > 1439 || endMinutes == null || endMinutes > 1439) {
      return bad("Use shift times like 09:30 AM.");
    }
    const grace =
      gracePeriodMinutes === undefined || gracePeriodMinutes === null || gracePeriodMinutes === ""
        ? existingDefaultShift?.graceMinutes ?? currentAttendance?.graceMinutes ?? DEFAULT_ATTENDANCE.graceMinutes
        : readInt(gracePeriodMinutes, 0, 120);
    if (grace == null) return bad("Grace minutes must be between 0 and 120.");
    const radius =
      geofenceRadiusMeters === undefined || geofenceRadiusMeters === null || geofenceRadiusMeters === ""
        ? currentAttendance?.radiusM ?? DEFAULT_ATTENDANCE.radiusM
        : readInt(geofenceRadiusMeters, 50, 5000);
    if (radius == null) return bad("The permitted area must be between 50 and 5000 metres.");
    const lateDays =
      latePenaltyDays === undefined || latePenaltyDays === null || latePenaltyDays === ""
        ? currentPayroll?.latesPerDeductedDay ?? DEFAULT_PAYROLL.latesPerDeductedDay
        : readInt(latePenaltyDays, 0, 31);
    if (lateDays == null) return bad("Lates per deducted day must be between 0 and 31.");
    const name =
      typeof shiftName === "string" && shiftName.trim()
        ? shiftName.trim()
        : existingDefaultShift?.name ?? "General shift";
    if (name.length > 80) return bad("Keep the shift name under 80 characters.");
    // Auto check-out: each kept as it is unless the request sends it, so an
    // older app that knows nothing of it can't switch it off by saving.
    if (autoCheckOut !== undefined && typeof autoCheckOut !== "boolean") {
      return bad("Auto check-out must be on or off.");
    }
    const autoAfter =
      autoCheckOutAfterMinutes === undefined || autoCheckOutAfterMinutes === null || autoCheckOutAfterMinutes === ""
        ? currentAttendance?.autoCheckOutAfterMinutes ?? 0
        : readInt(autoCheckOutAfterMinutes, 0, MAX_AUTO_CHECK_OUT_DELAY_MINUTES);
    if (autoAfter == null) {
      return bad(`Auto check-out can be up to ${MAX_AUTO_CHECK_OUT_DELAY_MINUTES} minutes after the shift ends.`);
    }

    // Overtime and working-hours fields: each kept as stored unless sent.
    // (null is a real value for lastCheckOutMinutes: it switches it off.)
    const work: AttendancePolicyPatch = {};
    if (lastCheckOutMinutes !== undefined) {
      if (lastCheckOutMinutes === null) work.lastCheckOutMinutes = null;
      else {
        const v = readInt(lastCheckOutMinutes, 0, LAST_CHECK_OUT_MAX_MINUTES);
        if (v == null) return bad("The last check-out time must be a time of day.");
        work.lastCheckOutMinutes = v;
      }
    }
    if (dayCountedBy !== undefined) {
      if (dayCountedBy !== "SHIFT" && dayCountedBy !== "HOURS") {
        return bad("A day is counted by the shift times or by the hours worked.");
      }
      work.dayCountedBy = dayCountedBy;
    }
    if (overtimeEnabled !== undefined) {
      if (typeof overtimeEnabled !== "boolean") return bad("Overtime must be on or off.");
      work.overtimeEnabled = overtimeEnabled;
    }
    const wholeFields: Array<[unknown, keyof AttendancePolicyPatch, number, number, string]> = [
      [overtimeMinimumMinutes, "overtimeMinimumMinutes", 0, OVERTIME_MINIMUM_MAX_MINUTES, "Minimum overtime must be between 0 and 240 minutes."],
      [overtimeReminderMinutes, "overtimeReminderMinutes", OVERTIME_REMINDER_MIN_MINUTES, OVERTIME_REMINDER_MAX_MINUTES, "The overtime reminder must be between 5 and 120 minutes."],
      [outsideAlertMinutes, "outsideAlertMinutes", 0, OUTSIDE_ALERT_MAX_MINUTES, "Time outside the area must be between 0 and 480 minutes."],
    ];
    for (const [value, key, min, max, message] of wholeFields) {
      if (value === undefined || value === null || value === "") continue;
      const v = readInt(value, min, max);
      if (v == null) return bad(message);
      (work as Record<string, unknown>)[key] = v;
    }
    if (overtimeRatePerHour !== undefined && overtimeRatePerHour !== null && overtimeRatePerHour !== "") {
      const v = Number(overtimeRatePerHour);
      if (!Number.isFinite(v) || v < 0 || v > OVERTIME_RATE_MAX) {
        return bad(`The overtime rate must be between 0 and ${OVERTIME_RATE_MAX} rupees an hour.`);
      }
      work.overtimeRatePerHour = v;
    }

    let offDays: number[] = currentCalendar?.weeklyOffDays ?? DEFAULT_CALENDAR.weeklyOffDays;
    if (Array.isArray(incomingOffDays)) {
      if (!incomingOffDays.every((n) => Number.isInteger(n) && n >= 0 && n <= 6)) {
        return bad("Weekly offs must be days of the week.");
      }
      offDays = incomingOffDays;
    } else if (Array.isArray(weeklyOff)) {
      const mapped = weeklyOff.map((dayName: unknown) =>
        DAY_NAMES.findIndex((d) => d.toLowerCase() === String(dayName).toLowerCase()),
      );
      if (mapped.some((i: number) => i === -1)) return bad("Weekly offs must be days of the week.");
      offDays = mapped;
    }
    if (new Set(offDays).size > 6) return bad("Leave at least one working day in the week.");

    // Holidays are replaced only when the request sends a list — the same
    // rules as saveWorkCalendarAction. Otherwise the current ones are kept.
    let holidayList = normaliseWorkCalendar(currentCalendar ?? DEFAULT_CALENDAR).holidays;
    if (holidays !== undefined) {
      if (!Array.isArray(holidays)) return bad("Holidays must be a list.");
      if (holidays.length > MAX_HOLIDAYS) return bad(`Up to ${MAX_HOLIDAYS} holidays can be listed.`);
      for (const h of holidays) {
        if (!h || typeof h.date !== "string" || !isDateKey(h.date)) {
          return bad("One of the holiday dates isn't a real date.");
        }
        const hName = typeof h.name === "string" ? h.name.trim() : "";
        if (!hName) return bad("Name every holiday.");
        if (hName.length > 80) return bad("Keep holiday names under 80 characters.");
      }
      holidayList = holidays.map((h: { date: string; name: string }) => ({ date: h.date, name: h.name.trim() }));
    }
    const calendarUpdate = normaliseWorkCalendar({ weeklyOffDays: offDays, holidays: holidayList });
    if (calendarUpdate.holidays.length !== holidayList.length) {
      return bad("Two holidays share a date. Keep one.");
    }

    const attendanceUpdate = mergeAttendancePolicy(
      currentAttendance as Record<string, unknown> | null,
      {
        graceMinutes: grace,
        radiusM: radius,
        requireReasonOutsideArea:
          currentAttendance?.requireReasonOutsideArea ?? DEFAULT_ATTENDANCE.requireReasonOutsideArea,
        autoCheckOut: typeof autoCheckOut === "boolean" ? autoCheckOut : undefined,
        autoCheckOutAfterMinutes: autoAfter,
        ...work,
      },
      new Date(),
    );
    const nextWork = readWorkPolicy(attendanceUpdate);
    const patchSent: AttendancePolicyPatch = {
      autoCheckOut: typeof autoCheckOut === "boolean" ? autoCheckOut : undefined,
      overtimeEnabled: work.overtimeEnabled,
      lastCheckOutMinutes: work.lastCheckOutMinutes,
    };
    const refusal = attendanceSaveRefusal(
      patchSent,
      nextWork,
      // The default shift is saved by this same request: the last check-out
      // time is checked against the times being saved.
      await attendanceSaveContext(session, patchSent, readWorkPolicy(currentAttendance), {
        defaultShift: { name, startMinutes, endMinutes },
      }),
    );
    if (refusal) return bad(refusal);

    // The late rule is a payroll policy: on the web it needs the Payroll
    // module as well. Only asked for when it actually changes.
    const previousLateDays = currentPayroll?.latesPerDeductedDay ?? DEFAULT_PAYROLL.latesPerDeductedDay;
    const payrollChanging = lateDays !== previousLateDays;
    if (payrollChanging) {
      const entitlements = await loadEntitlements(tenantId, userId);
      const payrollAccess = evaluateAccess({
        session,
        entitlements,
        module: "PAYROLL",
        permission: "policy.edit",
      });
      if (!payrollAccess.allowed) {
        return NextResponse.json(
          { ok: false, error: payrollAccess.message ?? "You can't change the late rule." },
          { status: 403 }
        );
      }
    }

    // ---- Write, each change audited as on the web ------------------------
    const shift = existingDefaultShift
      ? await db.shift.update({
          where: { id: existingDefaultShift.id },
          data: { name, startMinutes, endMinutes, graceMinutes: grace },
        })
      : await db.shift.create({
          data: { tenantId, name, startMinutes, endMinutes, graceMinutes: grace, isDefault: true },
        });
    await recordAuditEvent(session, {
      action: "policy.shift_saved",
      entityType: "shift",
      entityId: shift.id,
      after: { name: shift.name, start: shift.startMinutes, end: shift.endMinutes, grace: shift.graceMinutes },
    });

    const attendanceSaved = await setPolicy(tenantId, "attendance", attendanceUpdate, userId);
    await recordAuditEvent(session, {
      action: "policy.attendance_changed",
      entityType: "tenant_policy",
      entityId: tenantId,
      before: attendanceSaved.previous ?? undefined,
      after: { ...attendanceUpdate, version: attendanceSaved.version },
    });

    const calendarSaved = await setPolicy(tenantId, "work_calendar", calendarUpdate, userId);
    await recordAuditEvent(session, {
      action: "policy.work_calendar_changed",
      entityType: "tenant_policy",
      entityId: tenantId,
      before: calendarSaved.previous ?? undefined,
      after: { ...calendarUpdate, version: calendarSaved.version },
    });

    if (payrollChanging) {
      const payrollUpdate: LatePayrollPolicy = {
        latesPerDeductedDay: lateDays,
        deductAbsentDays: currentPayroll?.deductAbsentDays ?? DEFAULT_PAYROLL.deductAbsentDays,
      };
      const payrollSaved = await setPolicy(tenantId, "payroll", payrollUpdate, userId);
      await recordAuditEvent(session, {
        action: "policy.payroll_changed",
        entityType: "tenant_policy",
        entityId: tenantId,
        before: payrollSaved.previous ?? undefined,
        after: { ...payrollUpdate, version: payrollSaved.version },
      });
    }

    return NextResponse.json({
      ok: true,
      message: `Attendance & Shift rules updated (Version ${attendanceSaved.version} active).`,
      version: attendanceSaved.version,
    });
  } catch (err: unknown) {
    console.error("[API_V1_ATTENDANCE_RULES_PUT]", err);
    return NextResponse.json(
      { ok: false, error: "The rules could not be saved. Try again." },
      { status: 500 }
    );
  }
}
