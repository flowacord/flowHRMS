import "server-only";

import type { AppSession } from "@/lib/auth/types";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";

/**
 * Is route tracking on for this company (owner, 3 Dec 2026)? Yes whenever
 * its Field visits module and its location check (Attendance → Permitted-area
 * check, the `geofence` switch the phone and web check-ins follow) are both
 * on in Module Management. There is no separate switch in the field visit
 * rules and no per-person choice: everyone except owners is tracked, from
 * check-in to check-out, once they have agreed to the employee notice
 * (its route box is required — lib/consent/asked.ts).
 */
export async function routeTrackingOn(session: AppSession): Promise<boolean> {
  const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
  return (
    evaluateAccess({ session, entitlements, module: "FIELD_VISITS" }).allowed &&
    evaluateAccess({ session, entitlements, module: "ATTENDANCE", feature: "geofence" }).allowed
  );
}

/** Whose route is recorded when it is on: everyone but owners. */
export function trackedRole(roleKey: string): boolean {
  return roleKey !== "OWNER";
}
