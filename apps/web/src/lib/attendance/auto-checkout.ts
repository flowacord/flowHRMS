import "server-only";

import { getDb } from "@/lib/db";
import { recordSystemAuditEvent } from "@/lib/audit";
import { getPolicy, getPolicyVersion } from "@/lib/policies";
import { cutoffAfter, readWorkPolicy } from "@/lib/overtime/policy";
import { fillApprovedMinutes, finishOvertime } from "@/lib/overtime/service";
import { BUILT_IN_SHIFT } from "./shifts";
import {
  autoCheckOutTime,
  isVisitStale,
  MAX_OPEN_VISIT_HOURS,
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
  /** The company's last check-out time ended it, not the shift end. */
  byCutoff: boolean;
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
 *
 * Overtime visits are closed even with Auto check-out off (an admin may
 * have switched it off while one was open): at the day's cut-off, or —
 * with no cut-off — once the visit is older than a working stretch can be
 * (MAX_OPEN_VISIT_HOURS). And an overtime request whose visit is closed
 * but which was never finished (a failure at the time) is finished here.
 */
export async function settleAutoCheckOuts(input: {
  tenantId: string;
  timezone: string;
  now: Date;
  membershipId?: string;
}): Promise<AutoClosedVisit[]> {
  const { tenantId, timezone, now, membershipId } = input;
  const policy = await getPolicy<AutoCheckOutPolicy>(tenantId, "attendance");
  const closed = await settleOpenVisits({ tenantId, timezone, now, membershipId, policy });
  await finishUnfinishedOvertime(tenantId, membershipId);
  return closed;
}

async function settleOpenVisits(input: {
  tenantId: string;
  timezone: string;
  now: Date;
  membershipId?: string;
  policy: AutoCheckOutPolicy | null;
}): Promise<AutoClosedVisit[]> {
  const { tenantId, timezone, now, membershipId, policy } = input;
  const autoOn = Boolean(policy?.autoCheckOut);

  const since = policy?.autoCheckOutSince ? new Date(policy.autoCheckOutSince) : null;
  const lookback = new Date(now.getTime() - LOOKBACK_MS);
  const from = since && !Number.isNaN(since.getTime()) && since > lookback ? since : lookback;

  const db = getDb();
  const open = await db.attendancePunch.findMany({
    where: {
      tenantId,
      checkOutAt: null,
      // Regular visits only while Auto check-out is on, from when it was
      // switched on; overtime visits always, whenever they began.
      ...(autoOn
        ? { OR: [{ checkInAt: { gte: from, lt: now } }, { kind: "OVERTIME", checkInAt: { gte: lookback, lt: now } }] }
        : { kind: "OVERTIME", checkInAt: { gte: lookback, lt: now } }),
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
  const afterMinutes = policy?.autoCheckOutAfterMinutes ?? 0;
  // Through readWorkPolicy so an out-of-range stored value is clamped.
  const work = readWorkPolicy(policy ?? {});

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

    // The day's cut-off: the first last check-out time after its first check-in.
    const cutoff = cutoffAfter({
      after: dayFirstCheckInAt,
      checkInAt: dayFirstCheckInAt,
      lastCheckOutMinutes: work.lastCheckOutMinutes,
      timezone,
    });

    if (punch.kind === "OVERTIME") {
      // Overtime never ends at the shift end; the day's cut-off ends it for
      // the person. Without a usable cut-off (cleared, or none after the
      // visit began) it ends once older than a working stretch can be, so
      // it can never stay open — and block payroll — for good.
      const end =
        cutoff && cutoff > punch.checkInAt
          ? cutoff
          : isVisitStale(punch.checkInAt, now)
            ? new Date(punch.checkInAt.getTime() + MAX_OPEN_VISIT_HOURS * 3_600_000)
            : null;
      if (!end || end > now) continue;
      const shut = await db.$transaction(async (tx) => {
        const { count } = await tx.attendancePunch.updateMany({
          where: { id: punch.id, checkOutAt: null },
          data: { checkOutAt: end },
        });
        if (count === 0) return false;
        // The record's check-out moves; its auto check-out mark does not.
        await tx.attendanceRecord.update({
          where: { id: punch.record.id },
          data: { checkOutAt: end },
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
          checkOutAt: end.toISOString(),
        },
      });
      if (punch.overtimeRequest) {
        // A failure finishing the overtime must not stop other visits
        // settling; finishUnfinishedOvertime retries it on the next settle.
        try {
          await finishOvertime(tenantId, punch.overtimeRequest.id, end, "CUTOFF");
        } catch (error) {
          console.error("[overtime] could not finish the overtime request", {
            requestId: punch.overtimeRequest.id,
            error,
          });
        }
      }
      continue;
    }

    // Regular visits close by the auto check-out rule only while it is on.
    if (!autoOn) continue;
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
    // The cut-off capped the shift's end: say so on the screens.
    const byCutoff = cutoff != null && at.getTime() === cutoff.getTime();

    const done = await db.$transaction(async (tx) => {
      // Only if still open: a real check-out that landed meanwhile stands.
      const { count } = await tx.attendancePunch.updateMany({
        where: { id: punch.id, checkOutAt: null },
        data: { checkOutAt: at },
      });
      if (count === 0) return false;
      const marked: AttendanceSnapshot = {
        ...(snapshot ?? {}),
        autoCheckOut: {
          at: at.toISOString(),
          afterMinutes,
          policyVersion,
          ...(byCutoff ? { byCutoff: true } : {}),
        },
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
      byCutoff,
    });
  }
  return closed;
}

/**
 * Self-heal: an overtime request whose visit is closed but which was never
 * finished — finishOvertime failed at check-out or at the cut-off — is
 * finished now, at the visit's check-out (finishOvertime does nothing to
 * one already finished). The same goes for an approved request that was
 * finished but never got its minutes — an approval racing the finish, then
 * an error — which would block payroll for good: its minutes are filled
 * here (fillApprovedMinutes does nothing to one already filled). Errors
 * are logged, never thrown.
 */
async function finishUnfinishedOvertime(tenantId: string, membershipId?: string): Promise<void> {
  try {
    const stuck = await getDb().overtimeRequest.findMany({
      where: {
        tenantId,
        toAt: null,
        ...(membershipId ? { membershipId } : {}),
        punch: { checkOutAt: { not: null } },
      },
      select: { id: true, punch: { select: { checkOutAt: true, checkOutOutcome: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: BATCH,
    });
    for (const request of stuck) {
      if (!request.punch.checkOutAt) continue;
      try {
        // A person's own check-out records where they were; the cut-off doesn't.
        await finishOvertime(
          tenantId,
          request.id,
          request.punch.checkOutAt,
          request.punch.checkOutOutcome != null ? "PERSON" : "CUTOFF",
        );
      } catch (error) {
        console.error("[overtime] could not finish the overtime request", { requestId: request.id, error });
      }
    }
  } catch (error) {
    console.error("[overtime] could not look for unfinished overtime", { error });
  }
  try {
    const unpaid = await getDb().overtimeRequest.findMany({
      where: {
        tenantId,
        status: "APPROVED",
        approvedMinutes: null,
        toAt: { not: null },
        ...(membershipId ? { membershipId } : {}),
        punch: { checkOutAt: { not: null } },
      },
      select: { id: true },
      // Oldest first, so the same rows are taken in the same order every time.
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: BATCH,
    });
    for (const request of unpaid) {
      try {
        await fillApprovedMinutes(tenantId, request.id);
      } catch (error) {
        console.error("[overtime] could not fill the approved minutes", { requestId: request.id, error });
      }
    }
  } catch (error) {
    console.error("[overtime] could not look for approved overtime without minutes", { error });
  }
}
