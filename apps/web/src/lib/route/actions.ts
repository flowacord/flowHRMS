"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { checkAccess } from "@/lib/authz/guard";
import { getAppSession } from "@/lib/auth/session";
import { loadFieldVisitsPolicy } from "@/lib/field-visits/access";
import { setWorkRouteConsent } from "./consent";
import { setRouteTracking } from "./service";

type ActionResult = { ok: true; message: string } | { ok: false; error: string };

/** Switch route tracking on or off for one person (ROUTE-TRACKING.md §2). */
export async function setRouteTrackingAction(input: { membershipId: string; enabled: boolean }): Promise<ActionResult> {
  const parsed = z.object({ membershipId: z.string().uuid(), enabled: z.boolean() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose a person." };
  const { session, decision } = await checkAccess({ module: "FIELD_VISITS", permission: "fieldvisits.view" });
  if (!decision.allowed) return { ok: false, error: decision.message ?? "You can't choose who is tracked." };
  const published = await loadFieldVisitsPolicy(session.tenant.id);
  if (!published?.policy.routeTracking) {
    return { ok: false, error: "Turn route tracking on in Settings → Field visits first." };
  }
  const result = await setRouteTracking(session, parsed.data.membershipId, parsed.data.enabled, published.policy);
  if (!result.ok) return result;
  revalidatePath("/admin/field-visits/routes");
  return {
    ok: true,
    message: parsed.data.enabled
      ? `${result.name}'s route will be recorded from their next check-in, once they agree on their phone.`
      : `${result.name}'s route is no longer recorded.`,
  };
}

/** The person's own `work_route` choice, from Account → Privacy & consent. */
export async function setWorkRouteConsentAction(input: { granted: boolean }): Promise<ActionResult> {
  const session = await getAppSession();
  if (!session) return { ok: false, error: "Sign in again to continue." };
  const result = await setWorkRouteConsent(session, input.granted === true, "toggle:work-route/web");
  if (result.ok) revalidatePath("/account/privacy");
  return result;
}
