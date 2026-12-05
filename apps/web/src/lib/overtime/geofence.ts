import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";
import type { AppSession } from "@/lib/auth/types";

/** Is the Permitted-area (geofence) feature on for this company and person? */
export async function geofenceIsOn(session: AppSession): Promise<boolean> {
  const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
  return evaluateAccess({
    session,
    entitlements,
    module: "ATTENDANCE",
    feature: "geofence",
  }).allowed;
}
