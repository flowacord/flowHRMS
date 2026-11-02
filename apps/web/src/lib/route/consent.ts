import "server-only";

import type { AppSession } from "@/lib/auth/types";
import type { PurposeChoice } from "@/lib/consent/chain";
import { consentStandings, recordConsents, requestMeta } from "@/lib/consent/record";

/**
 * Route tracking — the employee notice's optional `work_route` choice
 * (ROUTE-TRACKING.md §2). Given or taken back in one tap, from the phone's
 * disclosure screen or Account → Privacy & consent; the rest of the notice
 * stays as agreed.
 */
export async function setWorkRouteConsent(
  session: AppSession,
  granted: boolean,
  method: string,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (session.source !== "supabase") return { ok: false, error: "Sign in again to continue." };
  if (session.membership.roleKey === "OWNER") return { ok: false, error: "Owners' routes are never recorded." };
  const [standing] = await consentStandings(session.user.id, ["employee"]);
  if (standing?.status.state !== "current" || !standing.status.choices.some((c) => c.key === "work_route")) {
    return { ok: false, error: "Accept the current notice first." };
  }
  const choices: PurposeChoice[] = standing.status.choices.map((c) =>
    c.key === "work_route" ? { ...c, granted } : c,
  );
  await recordConsents([
    {
      noticeKey: "employee",
      subject: "EMPLOYEE",
      action: "UPDATED",
      purposes: choices,
      userId: session.user.id,
      email: session.user.email ?? "",
      tenantId: session.tenant.id,
      tenantName: session.tenant.name,
      method,
      ...(await requestMeta()),
    },
  ]);
  return {
    ok: true,
    message: granted
      ? "Your route is shared from check-in to check-out — never before or after."
      : "Route sharing is off. Your manager will see that your route isn't shared.",
  };
}
