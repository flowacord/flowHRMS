import "server-only";

import { getDb } from "@/lib/db";
import { workDateInTimezone } from "@/lib/attendance/policy";
import {
  carriesOvertimeNow,
  earlierDayMayCarryOvertime,
  overtimeIsOn,
  type OvertimeDayRecord,
  type WorkPolicy,
} from "./policy";

/*
 * Kept apart from lib/overtime/punch.ts so the attendance read model
 * (lib/attendance/service.ts), which lib/overtime/service.ts imports, can
 * use it without an import cycle. Every query is filtered by tenant.
 */

/**
 * The earlier working day that still owns the overtime at `now`, when
 * today can't (earlierDayMayCarryOvertime): the person's latest day before
 * today, if its overtime is running or its overtime window — which may
 * run past midnight — contains `now` (carriesOvertimeNow). Null otherwise,
 * and always while overtime is off (overtimeIsOn).
 */
export async function earlierOvertimeDay(input: {
  tenantId: string;
  membershipId: string;
  timezone: string;
  /** Today's record, as it stands; null before the day's first check-in. */
  today: OvertimeDayRecord | null;
  now: Date;
  policy: WorkPolicy;
  geofenceOn: boolean;
}): Promise<(OvertimeDayRecord & { id: string }) | null> {
  if (!overtimeIsOn(input.policy, input.geofenceOn) || !earlierDayMayCarryOvertime(input.today)) {
    return null;
  }
  const earlier = await getDb().attendanceRecord.findFirst({
    where: {
      tenantId: input.tenantId,
      membershipId: input.membershipId,
      workDate: { lt: workDateInTimezone(input.now, input.timezone) },
      checkInAt: { not: null },
    },
    orderBy: { workDate: "desc" },
    select: {
      id: true,
      checkInAt: true,
      checkOutAt: true,
      policySnapshot: true,
      punches: { select: { kind: true, checkInAt: true, checkOutAt: true } },
    },
  });
  if (!earlier) return null;
  return carriesOvertimeNow({ record: earlier, policy: input.policy, timezone: input.timezone, now: input.now })
    ? earlier
    : null;
}
