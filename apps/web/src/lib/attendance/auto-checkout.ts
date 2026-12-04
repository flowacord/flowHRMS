import "server-only";

import { getDb } from "@/lib/db";
import { recordSystemAuditEvent } from "@/lib/audit";
import { getPolicy, getPolicyVersion } from "@/lib/policies";
import { cutoffAfter, readWorkPolicy } from "@/lib/overtime/policy";
import { finishOvertime } from "@/lib/overtime/service";
import { BUILT_IN_SHIFT } from "./shifts";
import {
  autoCheckOutTime,
  type AttendanceSnapshot,
  type AutoCheckOutPolicy,
} from "./policy";

/** Open visits looked at per call; any beyond are settled on the next. */
const BATCH = 200;

/** How far back an open visit is still looked for. */
const LOOKBACK_MS = 45 * 24 * 3_600_000;

export interface AutoClosedVisit {
  recordId: string;
  membershipId: string;
  checkInAt: Date;
  checkOutAt: Date;
}

/**
 * Close the visits the company's auto check-out rule has already ended.
 *
 * There is no scheduler, so this runs lazily — before a punch, and when a
 * person's day or a team's attendance is read — the way forgotten field
 * trips are settled (field-visits/service.ts → settleForgotten). The time
 * written is the shift end plus the company's delay, never the moment this
 * happens to run, so settling late changes nothing. The record says the
 * check-out was automatic, and the audit log says the system did it.
 *
 * `membershipId` settles one person; without it, the whole company.
 */
export async function settleAutoCheckOuts(input: {
  tenantId: string;
  timezone: string;
  now: Date;
  membershipId?: string;
}): Promise<AutoClosedVisit[]> {
  const { tenantId, timezone, now, membershipId } = input;
  const policy = await getPolicy<AutoCheckOutPolicy>(tenantId, "attendance");
  if (!policy?.autoCheckOut) return [];

  const since = policy.autoCheckOutSince ? new Date(policy.autoCheckOutSince) : null;
  const lookback = new Date(now.getTime() - LOOKBACK_MS);
  const from = since && !Number.isNaN(since.getTime()) && since > lookback ? since : lookback;

  const db = getDb();
  const open = await db.attendancePunch.findMany({
    where: {
      tenantId,
      checkOutAt: null,
      checkInAt: { gte: from, lt: now },
      record: { tenantId, ...(membershipId ? { membershipId } : {}) },
    },
    orderBy: { checkInAt: "desc" },
    take: BATCH,
    include: {
      record: {
        select: {
          id: true,
          membershipId: true,
          checkInAt: true,
          policySnapshot: true,
          membership: { select: { shift: true } },
        },
      },
      overtimeRequest: { select: { id: true } },
    },
  });
  if (open.length === 0) return [];

  const [defaultShift, policyVersion] = await Promise.all([
    db.shift.findFirst({ where: { tenantId, isDefault: true } }),
    getPolicyVersion(tenantId, "attendance"),
  ]);
  const afterMinutes = policy.autoCheckOutAfterMinutes ?? 0;
  // Through readWorkPolicy so an out-of-range stored value is clamped.
  const work = readWorkPolicy(policy);

  const closed: AutoClosedVisit[] = [];
  for (const punch of open) {
    const snapshot = punch.record.policySnapshot as AttendanceSnapshot | null;
    // The shift recorded with the check-in where the record kept it, so a
    // later shift change cannot move a past day's end; otherwise the one
    // the person works now.
    const shift =
      snapshot?.shift ?? punch.record.membership.shift ?? defaultShift ?? BUILT_IN_SHIFT;
    // The day's first check-in: the cut-off and an hours-counted end belong
    // to the working day, not to this visit's own check-in.
    const dayFirstCheckInAt = punch.record.checkInAt ?? punch.checkInAt;

    if (punch.kind === "OVERTIME") {
      // Overtime never ends at the shift end; only the day's cut-off ends it
      // for the person (the 18-hour stale rule applies elsewhere).
      const cutoff = cutoffAfter({
        after: dayFirstCheckInAt,
        checkInAt: dayFirstCheckInAt,
        lastCheckOutMinutes: work.lastCheckOutMinutes,
        timezone,
      });
      // A visit opened after the cut-off is left as it is.
      if (!cutoff || cutoff > now || cutoff <= punch.checkInAt) continue;
      const shut = await db.$transaction(async (tx) => {
        const { count } = await tx.attendancePunch.updateMany({
          where: { id: punch.id, checkOutAt: null },
          data: { checkOutAt: cutoff },
        });
        if (count === 0) return false;
        // The record's check-out moves; its auto check-out mark does not.
        await tx.attendanceRecord.update({
          where: { id: punch.record.id },
          data: { checkOutAt: cutoff },
        });
        return true;
      });
      if (!shut) continue;
      await recordSystemAuditEvent(tenantId, {
        action: "attendance.auto_checkout",
        entityType: "attendance_record",
        entityId: punch.record.id,
        metadata: {
          membershipId: punch.record.membershipId,
          punch: punch.sequence,
          kind: "OVERTIME",
          checkInAt: punch.checkInAt.toISOString(),
          checkOutAt: cutoff.toISOString(),
        },
      });
      if (punch.overtimeRequest) {
        // A failure finishing the overtime must not stop other visits settling.
        try {
          await finishOvertime(tenantId, punch.overtimeRequest.id, cutoff, "CUTOFF");
        } catch (error) {
          console.error("[overtime] could not finish the overtime request", {
            requestId: punch.overtimeRequest.id,
            error,
          });
        }
      }
      continue;
    }

    const at = autoCheckOutTime({
      checkInAt: punch.checkInAt,
      shiftEndMinutes: shift.endMinutes,
      shiftStartMinutes: shift.startMinutes,
      dayFirstCheckInAt,
      timezone,
      policy: {
        autoCheckOut: work.autoCheckOut,
        autoCheckOutAfterMinutes: work.autoCheckOutAfterMinutes,
        autoCheckOutSince: work.autoCheckOutSince,
        dayCountedBy: work.dayCountedBy,
        lastCheckOutMinutes: work.lastCheckOutMinutes,
      },
    });
    if (!at || at > now) continue;

    const done = await db.$transaction(async (tx) => {
      // Only if still open: a real check-out that landed meanwhile stands.
      const { count } = await tx.attendancePunch.updateMany({
        where: { id: punch.id, checkOutAt: null },
        data: { checkOutAt: at },
      });
      if (count === 0) return false;
      const marked: AttendanceSnapshot = {
        ...(snapshot ?? {}),
        autoCheckOut: { at: at.toISOString(), afterMinutes, policyVersion },
      };
      await tx.attendanceRecord.update({
        where: { id: punch.record.id },
        data: { checkOutAt: at, policySnapshot: JSON.parse(JSON.stringify(marked)) },
      });
      return true;
    });
    if (!done) continue;

    await recordSystemAuditEvent(tenantId, {
      action: "attendance.auto_checkout",
      entityType: "attendance_record",
      entityId: punch.record.id,
      metadata: {
        membershipId: punch.record.membershipId,
        punch: punch.sequence,
        checkInAt: punch.checkInAt.toISOString(),
        checkOutAt: at.toISOString(),
        afterMinutes,
        policyVersion,
      },
    });
    closed.push({
      recordId: punch.record.id,
      membershipId: punch.record.membershipId,
      checkInAt: punch.checkInAt,
      checkOutAt: at,
    });
  }
  return closed;
}
