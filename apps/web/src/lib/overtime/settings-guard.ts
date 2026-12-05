import "server-only";

import { getDb } from "@/lib/db";
import type { AppSession } from "@/lib/auth/types";
import { MAX_OPEN_VISIT_HOURS } from "@/lib/attendance/policy";
import { BUILT_IN_SHIFT } from "@/lib/attendance/shifts";
import { geofenceIsOn } from "./geofence";
import {
  switchesOvertimeOn,
  turnsOvertimeOff,
  type AttendancePolicyPatch,
  type ShiftSpan,
  type WorkPolicy,
} from "./policy";

/**
 * What attendanceSaveRefusal needs from outside the save itself, for both
 * settings writers (saveAttendancePolicyAction on the web, PUT
 * /api/v1/attendance/rules from the phone). Each part is read only when the
 * patch makes it matter:
 *
 * - `geofenceOn` when the save switches overtime on;
 * - `shifts` when the save sends a new last check-out time (or, from the
 *   phone, new default shift times) — every shift of the company, or the
 *   built-in one when it has none; empty otherwise, so nothing is checked.
 *   The phone's writer saves the default shift in the same request: pass
 *   it as `defaultShift` so the check reads the times being saved;
 * - `overtimeRunning` when the save would switch overtime off, clear the
 *   last check-out time or switch Auto check-out off: is any overtime
 *   visit open in the company (one older than a working stretch can be is
 *   a forgotten one and doesn't count)?
 *
 * Every query is filtered by tenant.
 */
export async function attendanceSaveContext(
  session: AppSession,
  patch: AttendancePolicyPatch,
  previous: WorkPolicy,
  opts: { defaultShift?: ShiftSpan; now?: Date } = {},
): Promise<{ geofenceOn: boolean; previous: WorkPolicy; shifts: ShiftSpan[]; overtimeRunning: boolean }> {
  const tenantId = session.tenant.id;
  const db = getDb();
  const now = opts.now ?? new Date();

  const geofenceOn = switchesOvertimeOn(patch, previous) ? await geofenceIsOn(session) : true;

  let shifts: ShiftSpan[] = [];
  if (typeof patch.lastCheckOutMinutes === "number") {
    const rows = await db.shift.findMany({
      where: { tenantId },
      select: { name: true, startMinutes: true, endMinutes: true, isDefault: true },
    });
    // Only a new time — or new default shift times from the phone — is
    // checked: both writers resend the stored time with every save, and a
    // time saved before this rule must not block unrelated changes.
    const storedDefault = rows.find((r) => r.isDefault);
    const shiftChanged =
      opts.defaultShift != null &&
      (!storedDefault ||
        storedDefault.startMinutes !== opts.defaultShift.startMinutes ||
        storedDefault.endMinutes !== opts.defaultShift.endMinutes);
    if (patch.lastCheckOutMinutes !== previous.lastCheckOutMinutes || shiftChanged) {
      const all: ShiftSpan[] = opts.defaultShift
        ? [...rows.filter((r) => !r.isDefault), opts.defaultShift]
        : rows;
      shifts = (all.length > 0 ? all : [BUILT_IN_SHIFT]).map((s) => ({
        name: s.name,
        startMinutes: s.startMinutes,
        endMinutes: s.endMinutes,
      }));
    }
  }

  const overtimeRunning = turnsOvertimeOff(patch, previous)
    ? (await db.attendancePunch.count({
        where: {
          tenantId,
          kind: "OVERTIME",
          checkOutAt: null,
          checkInAt: { gt: new Date(now.getTime() - MAX_OPEN_VISIT_HOURS * 3_600_000) },
        },
      })) > 0
    : false;

  return { geofenceOn, previous, shifts, overtimeRunning };
}
