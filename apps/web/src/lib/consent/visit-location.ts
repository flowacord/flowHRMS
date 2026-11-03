import "server-only";

import type { AppSession } from "@/lib/auth/types";
import type { PurposeChoice } from "./chain";
import { consentStandings, recordConsents, requestMeta } from "./record";

/**
 * Location at field-visit taps — the employee notice's optional
 * `visit_location` choice (FIELD-VISITS-MODULE.md §9). Given or taken back
 * in one tap, from the website's visit card, Account → Privacy & consent, or
 * the app's field visits screen; the rest of the notice stays as agreed.
 */
export async function setVisitLocationConsent(
  session: AppSession,
  granted: boolean,
  method: string,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (session.source !== "supabase") return { ok: false, error: "Sign in again to continue." };
  if (session.membership.roleKey === "OWNER") return { ok: false, error: "Owners don't record field visits." };
  const [standing] = await consentStandings(session.user.id, ["employee"]);
  if (standing?.status.state !== "current" || !standing.status.choices.some((c) => c.key === "visit_location")) {
    return { ok: false, error: "Accept the current notice first." };
  }
  const choices: PurposeChoice[] = standing.status.choices.map((c) =>
    c.key === "visit_location" ? { ...c, granted } : c,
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
      ? "Location will be saved at each visit tap — never in between."
      : "Location is off at visit taps. Your visits are recorded without it.",
  };
}
