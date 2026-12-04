import "server-only";

import type { AppSession } from "@/lib/auth/types";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";
import { loadWorkPolicy } from "@/lib/overtime/service";

/**
 * Is route tracking on for this company (owner, 3 Dec 2026)? Yes whenever
 * its location check (Attendance → Permitted-area check, the `geofence`
 * switch the phone and web check-ins follow) is on in Module Management,
 * together with either its Field visits module or Overtime (Attendance →
 * Overtime and working hours: the minutes inside the work area come from
 * the route, spec 2026-12-05-overtime-design §6.8). There is no separate
 * switch in the field visit rules and no per-person choice: everyone
 * except owners is tracked, from check-in to check-out (and, with
 * overtime on, after an automatic check-out while they stay at work —
 * service.ts → routeStanding), once they have agreed to the employee
 * notice (its route box is required — lib/consent/asked.ts).
 */
export async function routeTrackingOn(session: AppSession): Promise<boolean> {
  const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
  if (!evaluateAccess({ session, entitlements, module: "ATTENDANCE", feature: "geofence" }).allowed) {
    return false;
  }
  if (evaluateAccess({ session, entitlements, module: "FIELD_VISITS" }).allowed) return true;
  return (await loadWorkPolicy(session.tenant.id)).overtimeEnabled;
}

/** Whose route is recorded when it is on: everyone but owners. */
export function trackedRole(roleKey: string): boolean {
  return roleKey !== "OWNER";
}
