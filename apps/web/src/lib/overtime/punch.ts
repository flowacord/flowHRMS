import "server-only";

import { getDb } from "@/lib/db";
import type { AppSession } from "@/lib/auth/types";
import {
  type LocationOutcome,
  type TodayOvertime,
  type WorkedPunch,
} from "@/lib/attendance/policy";
import {
  overtimeEndedText,
  overtimeIsOn,
  resolveOvertimeAtCheckIn,
  todayOvertime,
  type OvertimeDayRecord,
  type OvertimeIntent,
  type WorkPolicy,
} from "./policy";
import { geofenceIsOn } from "./geofence";
import { earlierOvertimeDay } from "./earlier-day";
import { finishOvertime, loadWorkPolicy } from "./service";

/**
 * Overtime at the check-in and check-out taps (spec 2026-12-05-overtime
 * §6.4, §6.5, §6.12). The web's checkInAction / checkOutAction and the
 * phone's POST /api/v1/attendance/punch both come here, so the decision,
 * the finish and the words the person reads are the same on both.
 * GET /api/v1/attendance/today reads today's overtime from here too.
 *
 * Every query is filtered by tenant.
 */

/**
 * What a check-in tap means for overtime, for the web action and the
 * phone's punch API alike (resolveOvertimeAtCheckIn). `record` is today's
 * record as it stands before the tap. When today can't hold overtime, an
 * earlier day whose overtime window runs past midnight still can
 * (earlierOvertimeDay): `recordId` is the day overtime would start on.
 * The company settings are returned too, so the caller need not read them
 * again.
 */
export async function overtimeAtCheckIn(
  session: AppSession,
  i: {
    record: (OvertimeDayRecord & { id: string }) | null;
    outcome: LocationOutcome;
    now: Date;
  },
): Promise<{
  policy: WorkPolicy;
  intent: OvertimeIntent;
  window: { from: Date; until: Date } | null;
  /** The working day the intent is about; null on a first check-in. */
  recordId: string | null;
}> {
  const tenantId = session.tenant.id;
  const timezone = session.tenant.timezone;
  const [policy, geofenceOn] = await Promise.all([loadWorkPolicy(tenantId), geofenceIsOn(session)]);
  const record =
    (await earlierOvertimeDay({
      tenantId,
      membershipId: session.membership.id,
      timezone,
      today: i.record,
      now: i.now,
      policy,
      geofenceOn,
    })) ?? i.record;
  // Only asked when it can matter: overtime on and a day already recorded.
  const hasOvertime =
    overtimeIsOn(policy, geofenceOn) && record
      ? (await getDb().overtimeRequest.count({ where: { tenantId, recordId: record.id } })) > 0
      : false;
  const { intent, window } = resolveOvertimeAtCheckIn({
    policy,
    geofenceOn,
    roleKey: session.membership.roleKey,
    record,
    hasOvertime,
    outcome: i.outcome,
    now: i.now,
    timezone,
  });
  return { policy, intent, window, recordId: record?.id ?? null };
}

/**
 * After a check-out has closed an OVERTIME visit: finish its request and
 * say what was recorded. Never fails the check-out — the visit is closed
 * either way, so a failure here is logged and the person told it is
 * recorded. Null when the visit has no request (nothing to finish).
 */
export async function endOvertimeAtCheckOut(
  tenantId: string,
  punchId: string,
  at: Date,
  timezone: string,
): Promise<{ message: string; detail: string } | null> {
  const db = getDb();
  try {
    const request = await db.overtimeRequest.findFirst({
      where: { tenantId, punchId },
      select: { id: true },
    });
    if (!request) return null;
    await finishOvertime(tenantId, request.id, at, "PERSON");
    const finished = await db.overtimeRequest.findFirst({
      where: { id: request.id, tenantId },
      select: { status: true, insideMinutes: true },
    });
    return overtimeEndedText(at, timezone, finished);
  } catch (error) {
    console.error("[overtime] could not finish the overtime at check-out", { punchId, error });
    return overtimeEndedText(at, timezone, null);
  }
}

/**
 * Today's overtime for the person's own check-in screens (the web card's
 * context and GET /api/v1/attendance/today). `record` is the working day
 * the screen shows (today's, or an earlier day still owning its overtime:
 * earlierOvertimeDay). `policy` may be passed when the caller has already
 * read the attendance settings.
 */
export async function loadTodayOvertime(input: {
  tenantId: string;
  roleKey: string;
  /** The Permitted-area check: overtime is off without it. */
  geofenceOn: boolean;
  timezone: string;
  record:
    | (OvertimeDayRecord & {
        id: string;
        punches: readonly WorkedPunch[];
      })
    | null;
  shift: { startMinutes: number; endMinutes: number };
  now: Date;
  policy?: WorkPolicy;
}): Promise<TodayOvertime> {
  const policy = input.policy ?? (await loadWorkPolicy(input.tenantId));
  const request = input.record
    ? await getDb().overtimeRequest.findFirst({
        where: { tenantId: input.tenantId, recordId: input.record.id },
        select: {
          id: true,
          status: true,
          fromAt: true,
          toAt: true,
          insideMinutes: true,
          approvedMinutes: true,
        },
      })
    : null;
  return todayOvertime({
    policy,
    geofenceOn: input.geofenceOn,
    roleKey: input.roleKey,
    record: input.record,
    request,
    shift: input.shift,
    timezone: input.timezone,
    now: input.now,
  });
}
