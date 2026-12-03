import { NextRequest, NextResponse } from "next/server";
import type { AppSession } from "@/lib/auth/types";
import type { AttendancePunch, AttendanceRecord } from "@/generated/prisma/client";
import { recordAuditEvent } from "@/lib/audit";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";
import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";
import { dateKey, offDayOn, personWeeklyOff } from "@/lib/attendance/calendar";
import {
  formatClockTime as zonedClockTime,
  formatLongDate,
  effectiveRadiusM,
  isAutoCheckedOut,
  isVisitStale,
  lateMinutes as minutesLate,
  MAX_OPEN_VISIT_HOURS,
  minutesInTimezone,
  NO_WORK_LOCATION,
  workDateInTimezone,
} from "@/lib/attendance/policy";
import { loadWorkCalendar } from "@/lib/attendance/work-calendar";
import { loadAttendancePolicyMeta } from "@/lib/attendance/service";

export const dynamic = "force-dynamic";

/** An attendance feature switch, evaluated as the web does (lib/attendance/actions.ts). */
async function featureOn(session: AppSession, feature: string): Promise<boolean> {
  const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
  return evaluateAccess({ session, entitlements, module: "ATTENDANCE", feature }).allowed;
}

function getDistanceInMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3; // Earth radius in metres
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/**
 * Mobile Attendance Punch In / Out (POST /api/v1/attendance/punch)
 * Records real GPS coordinates, evaluates geofence against branch in PostgreSQL,
 * calculates shift lateness, and writes AttendanceRecord & AttendancePunch to PostgreSQL.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE" });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const caller = auth.membership;
    const session = auth.session;

    const body = await req.json().catch(() => ({}));
    const rawAction = String(body.action || body.type || "").trim().toLowerCase();
    let action: "check-in" | "check-out" | null = null;
    if (rawAction.includes("in")) {
      action = "check-in";
    } else if (rawAction.includes("out")) {
      action = "check-out";
    }

    if (!action) {
      return NextResponse.json(
        { ok: false, error: "Action must be 'check-in' or 'check-out'." },
        { status: 400 }
      );
    }

    const {
      latitude,
      longitude,
      accuracy,
      note,
      targetMembershipId,
      timestamp,
      isMocked,
    } = body;

    // 0. Coordinate & Accuracy Sanity Validation
    if (typeof latitude === "number" && (isNaN(latitude) || latitude < -90 || latitude > 90)) {
      return NextResponse.json(
        { ok: false, error: "Invalid latitude. Value must be a valid number between -90 and 90." },
        { status: 400 }
      );
    }
    if (typeof longitude === "number" && (isNaN(longitude) || longitude < -180 || longitude > 180)) {
      return NextResponse.json(
        { ok: false, error: "Invalid longitude. Value must be a valid number between -180 and 180." },
        { status: 400 }
      );
    }
    if (typeof accuracy === "number" && (isNaN(accuracy) || accuracy < 0)) {
      return NextResponse.json(
        { ok: false, error: "Invalid GPS accuracy. Accuracy uncertainty cannot be negative or undefined." },
        { status: 400 }
      );
    }

    // 1. Anti-Spoofing Guard: Reject Mock Locations
    if (isMocked === true) {
      return NextResponse.json(
        {
          ok: false,
          error: "Mock location detected. Attendance cannot be recorded using simulated GPS or spoofing apps.",
        },
        { status: 403 }
      );
    }

    // 2. Maximum Location Age Guard: 30 seconds initial policy
    if (typeof timestamp === "number" && timestamp > 0) {
      const nowMs = Date.now();
      const ageMs = Math.abs(nowMs - timestamp);
      if (ageMs > 30000) {
        return NextResponse.json(
          {
            ok: false,
            error: "Location reading is older than 30 seconds. Please wait a moment while your phone acquires a fresh satellite lock.",
          },
          { status: 422 }
        );
      }
    }

    // People punch only for themselves, as on the web: there is no
    // attendance override yet (catalog `attendance.override` is built:false).
    if (targetMembershipId && targetMembershipId !== caller.id) {
      return NextResponse.json(
        { ok: false, error: "You can only check yourself in or out." },
        { status: 403 }
      );
    }
    const effectiveMembership = caller;

    const tenantId = session.tenant.id;
    const membershipId = effectiveMembership.id;

    // 3. High-Confidence Accuracy Threshold Guard (> 100m rejected immediately; > 50m prompts to retry near window/Wi-Fi)
    if (typeof accuracy === "number" && accuracy > 100) {
      return NextResponse.json(
        {
          ok: false,
          error: `Reported GPS accuracy is insufficient (±${Math.round(accuracy)}m; target is ≤50m). Move closer to a window, turn on Wi-Fi, and retry.`,
        },
        { status: 422 }
      );
    }

    // The company's clock, never the server's (which runs on UTC): the day a
    // punch belongs to, its lateness and every time in the reply are read
    // in the tenant's timezone, exactly as the web does.
    const timeZone = session.tenant.timezone;
    const formatClockTime = (date: Date) => zonedClockTime(date, timeZone);
    const now = new Date();
    const workDate = workDateInTimezone(now, timeZone);

    // A visit the company's auto check-out rule has already ended is closed
    // before anything below looks for an open one (lib/attendance/auto-checkout.ts).
    const autoClosed = await settleAutoCheckOuts({
      tenantId,
      timezone: session.tenant.timezone,
      now,
      membershipId,
    });

    // Resolve branch: If user has canCheckInAtAnyBranch, allow nearest active branch
    let branch = effectiveMembership.branch;
    // The per-person roaming setting only counts when the company has the
    // feature on (lib/attendance/service.ts).
    const roams =
      effectiveMembership.canCheckInAtAnyBranch && (await featureOn(session, "any_branch_check_in"));
    if (roams && typeof latitude === "number" && typeof longitude === "number") {
      const allBranches = await db.branch.findMany({
        where: { tenantId, isActive: true },
      });
      if (allBranches.length > 0) {
        let nearestBranch = allBranches[0];
        let minDistance = Infinity;
        for (const b of allBranches) {
          if (b.lat != null && b.lng != null) {
            const d = getDistanceInMeters(latitude, longitude, b.lat, b.lng);
            if (d < minDistance) {
              minDistance = d;
              nearestBranch = b;
            }
          }
        }
        branch = nearestBranch;
      }
    }

    // No home location (and not someone who works across locations): never
    // judge them against another location, which used to be whichever the
    // database returned first. In a company with locations the check-in
    // goes to the manager for approval, saying why, as on the web.
    const areaMissing =
      !branch &&
      !roams &&
      (await db.branch.count({
        where: { tenantId, isActive: true, lat: { not: null }, lng: { not: null } },
      })) > 0;
    const branchLabel = branch?.name ?? (areaMissing ? "Work location not set" : "HQ");
    // A location without its own radius uses the company's default (Attendance
    // & pay rules), as on the web. This used to be a fixed 300 m on the phone.
    const { radiusM: companyRadiusM } = await loadAttendancePolicyMeta(tenantId);
    const radiusM = effectiveRadiusM(branch?.radiusM, companyRadiusM);

    // 4. Mathematical Three-Outcome Geofence Classification Model
    // Let d = measured distance, a = reported horizontal accuracy, R = allowed radius
    // 1. Inside:    d + a <= R        (Uncertainty circle completely fits inside geofence)
    // 2. Uncertain: d - a <= R < d + a (Uncertainty circle overlaps the geofence perimeter)
    // 3. Outside:   d - a > R         (Even the nearest inner edge lies outside geofence)
    let distanceM: number | null = null;
    let locationOutcome: "INSIDE" | "OUTSIDE" | "UNCONFIRMED" = "UNCONFIRMED";
    let classification: "INSIDE" | "UNCERTAIN" | "OUTSIDE" = "UNCERTAIN";

    if (areaMissing) {
      classification = "UNCERTAIN";
      locationOutcome = "UNCONFIRMED";
    } else if (
      typeof latitude === "number" &&
      typeof longitude === "number" &&
      branch?.lat != null &&
      branch?.lng != null
    ) {
      distanceM = getDistanceInMeters(latitude, longitude, branch.lat, branch.lng);
      const accuracyM = typeof accuracy === "number" ? Math.max(0, accuracy) : 15;

      if (distanceM + accuracyM <= radiusM) {
        classification = "INSIDE";
        locationOutcome = "INSIDE";
      } else if (distanceM - accuracyM <= radiusM) {
        classification = "UNCERTAIN";
        // Conservative model: uncertainty circle crosses the boundary.
        // Needs supervisor review rather than an unverified automatic punch.
        locationOutcome = "UNCONFIRMED";
      } else {
        classification = "OUTSIDE";
        locationOutcome = "OUTSIDE";
      }
    } else if (typeof latitude === "number" && typeof longitude === "number") {
      classification = "INSIDE";
      locationOutcome = "INSIDE";
    }

    // Resolve shift & lateness
    let shift = effectiveMembership.shift;
    if (!shift) {
      shift = await db.shift.findFirst({
        where: { tenantId, isDefault: true },
      });
    }

    // Late against the shift start on the company's clock; a weekly off or a
    // holiday is never late (lib/attendance/policy.ts computeCheckInState).
    let lateMinutes = 0;
    if (action === "check-in") {
      const [calendar, weeklyOff] = await Promise.all([
        loadWorkCalendar(tenantId),
        db.tenantMembership.findUnique({
          where: { id: membershipId },
          select: { hasOwnWeeklyOff: true, weeklyOffDays: true },
        }),
      ]);
      const offToday = offDayOn(dateKey(workDate), calendar, personWeeklyOff(calendar, weeklyOff));
      lateMinutes = offToday
        ? 0
        : minutesLate(minutesInTimezone(now, timeZone), {
            startMinutes: shift?.startMinutes ?? 540,
            endMinutes: shift?.endMinutes ?? 1080,
            graceMinutes: shift?.graceMinutes ?? 15,
          });
    }

    // =========================================================================
    // STATE MACHINE GUARD 1: Check for unclosed open session from previous day
    // =========================================================================
    const previousUnclosed = await db.attendanceRecord.findFirst({
      where: {
        tenantId,
        membershipId,
        workDate: { lt: workDate },
        checkInAt: { not: null },
        checkOutAt: null,
      },
      orderBy: { workDate: "desc" },
    });

    // It blocks a check-in only while it could still be a shift in progress
    // — a night shift not yet over — so the person checks out of it first.
    // One open longer than that is a forgotten check-out: as on the web it
    // counts no hours and does not stop today's check-in. (This used to
    // block for good, pointing at a regularisation flow that doesn't exist.)
    const previousStillRunning =
      previousUnclosed?.checkInAt != null && !isVisitStale(previousUnclosed.checkInAt, now);

    if (previousUnclosed && previousStillRunning && action === "check-in") {
      const prevDateFormatted = previousUnclosed.workDate.toISOString().split("T")[0];
      return NextResponse.json(
        {
          ok: false,
          errorCode: "PREVIOUS_SESSION_UNCLOSED",
          error: `You're still checked in from ${zonedClockTime(previousUnclosed.checkInAt!, session.tenant.timezone)} on ${formatLongDate(previousUnclosed.checkInAt!, session.tenant.timezone)}. Check out first, then check in again.`,
          unclosedSession: {
            recordId: previousUnclosed.id,
            workDate: prevDateFormatted,
            checkInAt: previousUnclosed.checkInAt,
          },
        },
        { status: 409 }
      );
    }

    // =========================================================================
    // STATE MACHINE GUARD 2: Check for approved leave on the work date
    // =========================================================================
    const approvedLeave = await db.leaveRequest.findFirst({
      where: {
        tenantId,
        membershipId,
        status: "APPROVED",
        startDate: { lte: workDate },
        endDate: { gte: workDate },
      },
    });

    if (approvedLeave && action === "check-in") {
      return NextResponse.json(
        {
          ok: false,
          errorCode: "EMPLOYEE_ON_LEAVE",
          error: `You have an approved ${approvedLeave.type} on record for today. Punch-in is disabled during approved leave periods unless cancelled by HR.`,
        },
        { status: 403 }
      );
    }

    // Find existing record for today (handling overnight shifts if check-out)
    // `punches` is absent when the record is yesterday's unclosed shift (below).
    let record: (AttendanceRecord & { punches?: AttendancePunch[] }) | null = await db.attendanceRecord.findFirst({
      where: {
        tenantId,
        membershipId,
        workDate,
      },
      include: {
        punches: { orderBy: { sequence: "asc" } },
      },
    });

    // If checking out and no record today, check if punch-out belongs to an overnight shift started yesterday
    if (!record && action === "check-out" && previousUnclosed) {
      // Too long ago to be one stretch of work — refused, as on the web
      // (lib/attendance/actions.ts → checkOutAction).
      if (!previousStillRunning) {
        return NextResponse.json(
          {
            ok: false,
            error: `Your last check-in was at ${zonedClockTime(previousUnclosed.checkInAt!, session.tenant.timezone)} on ${formatLongDate(previousUnclosed.checkInAt!, session.tenant.timezone)}, more than ${MAX_OPEN_VISIT_HOURS} hours ago, so this can't be recorded as one stretch of work. Tell your manager.`,
          },
          { status: 409 }
        );
      }
      record = previousUnclosed;
    }

    // Said once, on the tap that found it: which open day the company's
    // auto check-out rule closed, and when.
    const autoClosedNote = autoClosed
      .map(
        (v) =>
          ` Your check-in on ${formatLongDate(v.checkInAt, session.tenant.timezone)} was checked out automatically at ${zonedClockTime(v.checkOutAt, session.tenant.timezone)}, the end of your shift.`,
      )
      .join("");

    const isCheckIn = action === "check-in";
    const timeFormatted = formatClockTime(now);

    // =========================================================================
    // STATE MACHINE GUARD 3: Punch Out when already checked out
    // =========================================================================
    if (!isCheckIn && record && record.checkInAt && record.checkOutAt) {
      return NextResponse.json({
        ok: true,
        message: isAutoCheckedOut(record)
          ? `Checked out automatically at ${zonedClockTime(record.checkOutAt, session.tenant.timezone)}, the end of your shift.`
          : `Already checked out at ${formatClockTime(record.checkOutAt)}. Shift concluded.`,
        punch: {
          action: "check-out",
          timestamp: record.checkOutAt.toISOString(),
          formattedTime: formatClockTime(record.checkOutAt),
          latitude: record.checkOutLat,
          longitude: record.checkOutLng,
          branch: branchLabel,
        },
      });
    }

    if (isCheckIn) {
      if (record && record.checkInAt && !record.checkOutAt) {
        return NextResponse.json({
          ok: true,
          message: `Already checked in at ${formatClockTime(record.checkInAt)}.`,
          punch: {
            action: "check-in",
            timestamp: record.checkInAt.toISOString(),
            formattedTime: formatClockTime(record.checkInAt),
            latitude: record.checkInLat,
            longitude: record.checkInLng,
            branch: branchLabel,
            geofenceMatched: record.checkInOutcome === "INSIDE",
          },
        });
      }

      if (!record) {
        // Determine review status based on 3-outcome model
        const needsReview = classification !== "INSIDE";
        const initialStatus = needsReview ? "PENDING" : "NONE";
        const reasonText = areaMissing
          ? `${NO_WORK_LOCATION}.${note ? ` ${note}` : ""}`
          : note
          ? note
          : classification === "UNCERTAIN"
            ? `Boundary uncertainty: Position (${distanceM}m) with ±${Math.round(accuracy || 0)}m GPS accuracy overlaps ${radiusM}m geofence perimeter.`
            : classification === "OUTSIDE"
              ? `Outside permitted perimeter (${distanceM}m from ${branch?.name || "branch"}).`
              : null;

        // Perform record creation atomically in a database transaction
        const clientCapturedDate = typeof timestamp === "number" && timestamp > 0 ? new Date(timestamp) : null;

        const txResult = await db.$transaction(async (tx) => {
          const newRecord = await tx.attendanceRecord.create({
            data: {
              tenantId,
              membershipId,
              workDate,
              checkInAt: now,
              checkInLat: typeof latitude === "number" ? latitude : null,
              checkInLng: typeof longitude === "number" ? longitude : null,
              checkInAccuracyM: typeof accuracy === "number" ? accuracy : null,
              checkInDistanceM: distanceM,
              checkInOutcome: locationOutcome,
              checkInReason: reasonText,
              lateMinutes,
              branchId: branch?.id ?? null,
              reviewStatus: initialStatus,
            },
            include: { punches: true },
          });

          await tx.attendancePunch.create({
            data: {
              tenantId,
              recordId: newRecord.id,
              sequence: 1,
              checkInAt: now,
              checkInClientAt: clientCapturedDate,
              checkInLat: typeof latitude === "number" ? latitude : null,
              checkInLng: typeof longitude === "number" ? longitude : null,
              checkInAccuracyM: typeof accuracy === "number" ? accuracy : null,
              checkInDistanceM: distanceM,
              checkInOutcome: locationOutcome,
              checkInReason: reasonText || note || null,
              branchId: branch?.id ?? null,
            },
          });

          return newRecord;
        });

        record = txResult;

        await recordAuditEvent(session, {
          action: "attendance.checkin",
          entityType: "attendance_record",
          entityId: txResult.id,
          reason: reasonText ?? undefined,
          after: {
            checkInAt: now.toISOString(),
            outcome: locationOutcome,
            distanceM,
            lateMinutes,
            branch: branch?.name ?? null,
          },
        });
      } else {
        // A closed day re-opens only when the company allows more than one
        // visit a day — otherwise say no, as the web does.
        if (!(await featureOn(session, "multiple_punch"))) {
          return NextResponse.json(
            {
              ok: false,
              error: `You already checked out at ${record.checkOutAt ? formatClockTime(record.checkOutAt) : "an earlier time"}. Your company records one check-in per day, so this one can't be added. Ask your manager if you worked again today.`,
            },
            { status: 409 }
          );
        }
        // Re-opening visit or multi-punch in atomic transaction
        const existingRec = record!;
        const clientCapturedDate = typeof timestamp === "number" && timestamp > 0 ? new Date(timestamp) : null;
        const nextSeq = (existingRec.punches?.length ?? 0) + 1;

        await db.$transaction(async (tx) => {
          await tx.attendanceRecord.update({
            where: { id: existingRec.id },
            data: {
              checkOutAt: null,
              checkOutLat: null,
              checkOutLng: null,
              checkOutOutcome: null,
            },
          });

          await tx.attendancePunch.create({
            data: {
              tenantId,
              recordId: existingRec.id,
              sequence: nextSeq,
              checkInAt: now,
              checkInClientAt: clientCapturedDate,
              checkInLat: typeof latitude === "number" ? latitude : null,
              checkInLng: typeof longitude === "number" ? longitude : null,
              checkInAccuracyM: typeof accuracy === "number" ? accuracy : null,
              checkInDistanceM: distanceM,
              checkInOutcome: locationOutcome,
              branchId: branch?.id ?? null,
            },
          });
        });

        await recordAuditEvent(session, {
          action: "attendance.checkin",
          entityType: "attendance_record",
          entityId: existingRec.id,
          after: {
            punch: nextSeq,
            checkInAt: now.toISOString(),
            outcome: locationOutcome,
            distanceM,
            branch: branch?.name ?? null,
          },
        });
      }

      let matchMsg = "";
      if (areaMissing) {
        matchMsg = `${NO_WORK_LOCATION}, so this goes to your manager for approval.`;
      } else if (classification === "INSIDE") {
        matchMsg = distanceM != null
          ? `Verified inside: ${distanceM}m with ±${Math.round(accuracy || 0)}m precision (inside ${radiusM}m geofence).`
          : "Location verified with GPS stamp.";
      } else if (classification === "UNCERTAIN") {
        matchMsg = `Uncertain geofence margin: ${distanceM}m (±${Math.round(accuracy || 0)}m). Boundary overlap flagged for supervisor review.`;
      } else {
        matchMsg = `Outside geofence: ${distanceM}m from ${branch?.name ?? "branch"}. Flagged for review.`;
      }

      return NextResponse.json({
        ok: true,
        message: `Checked In at ${timeFormatted}. ${matchMsg}${autoClosedNote}`,
        punch: {
          action: "check-in",
          timestamp: now.toISOString(),
          formattedTime: timeFormatted,
          latitude,
          longitude,
          distanceM,
          accuracyM: accuracy,
          classification,
          branch: branchLabel,
          geofenceMatched: classification === "INSIDE",
        },
      });
    } else {
      // Check-out
      if (!record || !record.checkInAt) {
        return NextResponse.json(
          { ok: false, error: "Cannot check out without checking in first." },
          { status: 400 }
        );
      }

      // Update AttendanceRecord
      await db.attendanceRecord.update({
        where: { id: record.id },
        data: {
          checkOutAt: now,
          checkOutLat: typeof latitude === "number" ? latitude : null,
          checkOutLng: typeof longitude === "number" ? longitude : null,
          checkOutOutcome: locationOutcome,
        },
      });

      // Close the open punch sequence
      const openPunch = await db.attendancePunch.findFirst({
        where: {
          tenantId,
          recordId: record.id,
          checkOutAt: null,
        },
        orderBy: { sequence: "desc" },
      });

      if (openPunch) {
        await db.attendancePunch.update({
          where: { id: openPunch.id },
          data: {
            checkOutAt: now,
            checkOutLat: typeof latitude === "number" ? latitude : null,
            checkOutLng: typeof longitude === "number" ? longitude : null,
            checkOutOutcome: locationOutcome,
          },
        });
      }

      await recordAuditEvent(session, {
        action: "attendance.checkout",
        entityType: "attendance_record",
        entityId: record.id,
        after: {
          checkOutAt: now.toISOString(),
          outcome: locationOutcome,
          branch: branch?.name ?? null,
        },
      });

      const workedMs = now.getTime() - new Date(record.checkInAt).getTime();
      const workedHours = (workedMs / 3600000).toFixed(1);

      return NextResponse.json({
        ok: true,
        message: `Checked Out successfully at ${timeFormatted}. Shift duration: ${workedHours} hrs.`,
        punch: {
          action: "check-out",
          timestamp: now.toISOString(),
          formattedTime: timeFormatted,
          latitude,
          longitude,
          workedHours,
          branch: branchLabel,
        },
      });
    }
  } catch (err: unknown) {
    console.error("[API_V1_ATTENDANCE_PUNCH]", err);
    return NextResponse.json(
      { ok: false, error: "Your punch could not be recorded. Try again." },
      { status: 500 }
    );
  }
}
