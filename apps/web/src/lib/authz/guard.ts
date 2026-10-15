import "server-only";

import { redirect } from "next/navigation";
import type { ModuleKey, PermissionKey } from "@/lib/catalog";
import { getAppSession, getOwnSession } from "@/lib/auth/session";
import type { AppSession } from "@/lib/auth/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { outstandingNotices } from "@/lib/consent/record";
import { accessState, isPaused } from "@/lib/billing/pricing";
import { loadEntitlements } from "./entitlements";
import { evaluateAccess, type AccessDecision } from "./flags";

/**
 * Server-side route and action guards. These are the enforcement layer —
 * navigation only *reflects* these decisions, it never replaces them
 * (Product Constitution §5).
 */

/**
 * Require a signed-in, tenant-resolved session.
 * - Anonymous → /sign-in.
 * - Authenticated but not provisioned (no user row / no active membership)
 *   → /unauthorized. Never back to /sign-in: the proxy bounces signed-in
 *   users off that route, which would loop.
 */
export async function requireSession(options?: {
  /** For the few pages a paused company still needs: paying, mainly. */
  allowPaused?: boolean;
  /** The signed-in person's own session, never a support session (the platform area). */
  own?: boolean;
}): Promise<AppSession> {
  const session = options?.own ? await getOwnSession() : await getAppSession();
  if (!session) {
    const supabase = await createSupabaseServerClient();
    const authUser = supabase
      ? (await supabase.auth.getUser()).data.user
      : null;
    redirect(authUser ? "/onboarding" : "/sign-in");
  }
  // DPDP Act s.6: no processing without consent to the notice that applies
  // to this person, at its current version. Everything in the app passes
  // through here, so this is the one place it is enforced. /consent itself
  // does not call requireSession.
  // Flowacord support is not a person the company's notices address; the
  // support identity has no sign-in and consents to nothing.
  if (!session.support && (await outstandingNotices(session)).length > 0) redirect("/consent");
  // A trial that has run out, or a paid period a week past its end, pauses
  // the company: data is kept, nothing can be done until it pays or
  // Flowacord extends it. /trial-ended does not call requireSession, and
  // /subscription passes allowPaused so the company can pay its way back.
  if (!options?.allowPaused && isPaused(accessState(session.tenant, new Date()))) {
    redirect("/trial-ended");
  }
  return session;
}

/**
 * Require the Platform Super Admin, who operates the SaaS across companies.
 *
 * This is the ONLY guard in the codebase that admits someone to data
 * belonging to more than one tenant, so it is deliberately narrow: a single
 * boolean on the user record, set in the database, with no permission or
 * role that can grant it. A tenant Owner cannot reach it however many
 * permissions they collect.
 *
 * It does NOT by itself confer the right to act inside a company. That is
 * a support session (lib/auth/support.ts, docs/md/SUPPORT-ACCESS.md),
 * opened deliberately from /platform, recorded, and shown to the company as
 * "Flowacord support". This guard always reads the admin's OWN session, so
 * the platform area stays reachable while a support session is open.
 */
export async function requirePlatformAdmin(): Promise<AppSession> {
  const session = await requireSession({ own: true });
  if (!session.user.isPlatformAdmin) redirect("/unauthorized");
  return session;
}

/** Require the admin area entry permission or show the unauthorized state. */
export async function requireAdminArea(): Promise<AppSession> {
  const session = await requireSession();
  if (!session.permissions.has("admin.access")) redirect("/unauthorized");
  return session;
}

/**
 * Evaluate module/feature/permission access for the current request.
 * Returns the decision — callers choose redirect, 403 response, or
 * in-place explanation (module-disabled empty state).
 */
export async function checkAccess(input: {
  module: ModuleKey;
  feature?: string;
  permission?: PermissionKey;
}): Promise<{ session: AppSession; decision: AccessDecision }> {
  const session = await requireSession();
  const entitlements = await loadEntitlements(
    session.tenant.id,
    session.user.id,
  );
  const decision = evaluateAccess({ session, entitlements, ...input });
  return { session, decision };
}

/** Guard a page: redirect to the unauthorized state when denied. */
export async function requireAccess(input: {
  module: ModuleKey;
  feature?: string;
  permission?: PermissionKey;
}): Promise<AppSession> {
  const { session, decision } = await checkAccess(input);
  if (!decision.allowed) redirect("/unauthorized");
  return session;
}

export function hasPermission(
  session: AppSession,
  permission: PermissionKey,
): boolean {
  return session.permissions.has(permission);
}
