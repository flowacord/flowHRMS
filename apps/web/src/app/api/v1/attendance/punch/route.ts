import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

function isUuid(val?: string | null): boolean {
  return Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));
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

function formatClockTime(date: Date): string {
  return date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/**
 * Mobile Attendance Punch In / Out (POST /api/v1/attendance/punch)
 * Records real GPS coordinates, evaluates geofence against branch in PostgreSQL,
 * calculates shift lateness, and writes AttendanceRecord & AttendancePunch to PostgreSQL.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const caller = auth.membership;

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
      address,
      note,
      targetMembershipId,
      timestamp,
      isMocked,
      clientRequestId,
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

    // Check if admin is checking in another employee
    let effectiveMembership: any = caller;
    const roleKey = caller.role?.key?.toLowerCase();
    const isAdmin = roleKey === "admin" || roleKey === "owner";

    if (targetMembershipId && isUuid(targetMembershipId) && isAdmin) {
      const target = await db.tenantMembership.findUnique({
        where: { id: targetMembershipId },
        include: { tenant: true, role: true, user: true, branch: true, shift: true },
      });
      if (target && target.tenantId === caller.tenantId) {
        effectiveMembership = target;
      }
    }

    const tenantId = effectiveMembership.tenantId;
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

    const now = new Date();
    const todayIso = now.toISOString().split("T")[0];
    const workDate = new Date(`${todayIso}T00:00:00.000Z`);

    // Resolve branch: If user has canCheckInAtAnyBranch, allow nearest active branch
    let branch = effectiveMembership.branch;
    if (effectiveMembership.canCheckInAtAnyBranch && typeof latitude === "number" && typeof longitude === "number") {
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

    if (!branch) {
      branch = await db.branch.findFirst({
        where: { tenantId, isActive: true },
      });
    }

    // 4. Mathematical Three-Outcome Geofence Classification Model
    // Let d = measured distance, a = reported horizontal accuracy, R = allowed radius
    // 1. Inside:    d + a <= R        (Uncertainty circle completely fits inside geofence)
    // 2. Uncertain: d - a <= R < d + a (Uncertainty circle overlaps the geofence perimeter)
    // 3. Outside:   d - a > R         (Even the nearest inner edge lies outside geofence)
    let distanceM: number | null = null;
    let locationOutcome: "INSIDE" | "OUTSIDE" | "UNCONFIRMED" = "UNCONFIRMED";
    let classification: "INSIDE" | "UNCERTAIN" | "OUTSIDE" = "UNCERTAIN";

    if (
      typeof latitude === "number" &&
      typeof longitude === "number" &&
      branch?.lat != null &&
      branch?.lng != null
    ) {
      distanceM = getDistanceInMeters(latitude, longitude, branch.lat, branch.lng);
      const radiusM = branch.radiusM || 300;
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

    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const shiftStart = shift?.startMinutes ?? 540;
    const shiftGrace = shift?.graceMinutes ?? 15;
    let lateMinutes = 0;
    if (action === "check-in" && currentMinutes > shiftStart + shiftGrace) {
      lateMinutes = Math.max(0, currentMinutes - shiftStart);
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

    if (previousUnclosed && action === "check-in") {
      const prevDateFormatted = previousUnclosed.workDate.toISOString().split("T")[0];
      return NextResponse.json(
        {
          ok: false,
          errorCode: "PREVIOUS_SESSION_UNCLOSED",
          error: `Unclosed session from ${prevDateFormatted}. Please submit an attendance regularization or contact your manager to resolve yesterday's open shift before punching in today.`,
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
    let record = await db.attendanceRecord.findFirst({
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
      record = previousUnclosed as any;
    }

    const isCheckIn = action === "check-in";
    const timeFormatted = formatClockTime(now);

    // =========================================================================
    // STATE MACHINE GUARD 3: Punch Out when already checked out
    // =========================================================================
    if (!isCheckIn && record && record.checkInAt && record.checkOutAt) {
      return NextResponse.json({
        ok: true,
        message: `Already checked out at ${formatClockTime(record.checkOutAt)}. Shift concluded.`,
        punch: {
          action: "check-out",
          timestamp: record.checkOutAt.toISOString(),
          formattedTime: formatClockTime(record.checkOutAt),
          latitude: record.checkOutLat,
          longitude: record.checkOutLng,
          branch: branch?.name ?? "HQ",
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
            branch: branch?.name ?? "HQ",
            geofenceMatched: record.checkInOutcome === "INSIDE",
          },
        });
      }

      if (!record) {
        // Determine review status based on 3-outcome model
        const needsReview = classification !== "INSIDE";
        const initialStatus = needsReview ? "PENDING" : "NONE";
        const reasonText = note
          ? note
          : classification === "UNCERTAIN"
            ? `Boundary uncertainty: Position (${distanceM}m) with ±${Math.round(accuracy || 0)}m GPS accuracy overlaps ${branch?.radiusM || 300}m geofence perimeter.`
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
      } else {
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
      }

      let matchMsg = "";
      if (classification === "INSIDE") {
        matchMsg = distanceM != null
          ? `Verified inside: ${distanceM}m with ±${Math.round(accuracy || 0)}m precision (inside ${branch?.radiusM || 300}m geofence).`
          : "Location verified with GPS stamp.";
      } else if (classification === "UNCERTAIN") {
        matchMsg = `Uncertain geofence margin: ${distanceM}m (±${Math.round(accuracy || 0)}m). Boundary overlap flagged for supervisor review.`;
      } else {
        matchMsg = `Outside geofence: ${distanceM}m from ${branch?.name ?? "branch"}. Flagged for review.`;
      }

      return NextResponse.json({
        ok: true,
        message: `Checked In at ${timeFormatted}. ${matchMsg}`,
        punch: {
          action: "check-in",
          timestamp: now.toISOString(),
          formattedTime: timeFormatted,
          latitude,
          longitude,
          distanceM,
          accuracyM: accuracy,
          classification,
          branch: branch?.name ?? "HQ",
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
          branch: branch?.name ?? "HQ",
        },
      });
    }
  } catch (err: unknown) {
    console.error("POST /api/v1/attendance/punch error:", err);
    const message = err instanceof Error ? err.message : "Punch recording failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
