import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getPolicy, setPolicy, getPolicyVersion } from "@/lib/policies";
import { normaliseWorkCalendar } from "@/lib/attendance/calendar";

export const dynamic = "force-dynamic";

interface AttendancePolicy {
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

function parseTimeStringToMinutes(timeStr: string): number {
  if (!timeStr) return 570;
  const clean = timeStr.trim().toUpperCase();
  const match = clean.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/);
  if (!match) return 570;
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const ampm = match[3];
  if (ampm === "PM" && h < 12) h += 12;
  if (ampm === "AM" && h === 12) h = 0;
  return h * 60 + m;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Attendance & Shift Rules API (GET & PUT /api/v1/attendance/rules)
 * Connected directly to live PostgreSQL database (shifts, branches, tenant_policies).
 */
export async function GET(req: NextRequest) {
  try {
    const db = getDb();
    const headerEmail = req.headers.get("x-user-email");
    const headerUserId = req.headers.get("x-user-id");
    const headerTenantId = req.headers.get("x-tenant-id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;

    if (!tenantId && (headerEmail || headerUserId)) {
      const user = await db.user.findFirst({
        where: headerEmail
          ? { email: { equals: headerEmail, mode: "insensitive" } }
          : isUuid(headerUserId)
            ? { id: headerUserId! }
            : undefined,
        include: { memberships: { take: 1 } },
      }).catch(() => null);
      tenantId = user?.memberships?.[0]?.tenantId ?? null;
    }

    if (!tenantId) {
      tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9";
    }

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
    const [attendancePolicyRaw, workCalendarRaw, payrollPolicyRaw, attendanceVersion] =
      await Promise.all([
        getPolicy<AttendancePolicy>(tenantId, "attendance").catch(() => null),
        getPolicy<WorkCalendarPolicy>(tenantId, "work_calendar").catch(() => null),
        getPolicy<LatePayrollPolicy>(tenantId, "payroll").catch(() => null),
        getPolicyVersion(tenantId, "attendance").catch(() => 1),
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
    const message = err instanceof Error ? err.message : "Failed to load attendance rules";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const db = getDb();
    const headerEmail = req.headers.get("x-user-email");
    const headerUserId = req.headers.get("x-user-id");
    const headerTenantId = req.headers.get("x-tenant-id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;
    let userId: string | null = isUuid(headerUserId) ? headerUserId : null;

    if (!tenantId && (headerEmail || headerUserId)) {
      const user = await db.user.findFirst({
        where: headerEmail
          ? { email: { equals: headerEmail, mode: "insensitive" } }
          : isUuid(headerUserId)
            ? { id: headerUserId! }
            : undefined,
        include: { memberships: { take: 1 } },
      }).catch(() => null);
      tenantId = user?.memberships?.[0]?.tenantId ?? null;
      userId = user?.id ?? null;
    }

    if (!tenantId) {
      tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9";
    }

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
    } = body;

    const startMinutes =
      typeof shiftStart === "number"
        ? shiftStart
        : parseTimeStringToMinutes(shiftStart);

    const endMinutes =
      typeof shiftEnd === "number"
        ? shiftEnd
        : parseTimeStringToMinutes(shiftEnd);

    const grace =
      typeof gracePeriodMinutes === "number"
        ? gracePeriodMinutes
        : parseInt(String(gracePeriodMinutes || "10"), 10) || 10;

    const radius =
      typeof geofenceRadiusMeters === "number"
        ? geofenceRadiusMeters
        : parseInt(String(geofenceRadiusMeters || "300"), 10) || 300;

    const lateDays =
      typeof latePenaltyDays === "number"
        ? latePenaltyDays
        : parseInt(String(latePenaltyDays || "3"), 10) || 3;

    // Convert weekly off day strings to numbers
    let offDays: number[] = [0];
    if (Array.isArray(incomingOffDays)) {
      offDays = incomingOffDays.filter((n) => typeof n === "number" && n >= 0 && n <= 6);
    } else if (Array.isArray(weeklyOff)) {
      offDays = weeklyOff.map((dayName: string) => {
        const idx = DAY_NAMES.findIndex((d) => d.toLowerCase() === String(dayName).toLowerCase());
        return idx !== -1 ? idx : 0;
      });
    }

    // 1. Update/Upsert default shift in database
    const existingDefaultShift = await db.shift.findFirst({
      where: { tenantId, isDefault: true },
    });

    if (existingDefaultShift) {
      await db.shift.update({
        where: { id: existingDefaultShift.id },
        data: {
          startMinutes,
          endMinutes,
          graceMinutes: grace,
          name: shiftName || existingDefaultShift.name,
        },
      });
    } else {
      await db.shift.create({
        data: {
          tenantId,
          name: shiftName || "General shift",
          startMinutes,
          endMinutes,
          graceMinutes: grace,
          isDefault: true,
        },
      });
    }

    // 2. Update versioned attendance policy
    const attendanceUpdate: AttendancePolicy = {
      graceMinutes: grace,
      radiusM: radius,
      requireReasonOutsideArea: true,
    };
    const { version } = await setPolicy(tenantId, "attendance", attendanceUpdate, userId ?? undefined);

    // 3. Update versioned work calendar
    const calendarUpdate = normaliseWorkCalendar({
      weeklyOffDays: offDays,
      holidays: [],
    });
    await setPolicy(tenantId, "work_calendar", calendarUpdate, userId ?? undefined);

    // 4. Update versioned payroll late policy
    const payrollUpdate: LatePayrollPolicy = {
      latesPerDeductedDay: lateDays,
      deductAbsentDays: true,
    };
    await setPolicy(tenantId, "payroll", payrollUpdate, userId ?? undefined);

    return NextResponse.json({
      ok: true,
      message: `Attendance & Shift rules updated (Version ${version} active).`,
      version,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to save attendance rules";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
