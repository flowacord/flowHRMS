import "server-only";

import { parseSignInIdentifier } from "@flowhrms/validation";
import { getDb } from "@/lib/db";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

/**
 * What Supabase signs people in with is an email and a password. People who
 * have no email (they join with a mobile number) get a made-up address that
 * only exists inside Supabase: their user id at a domain that can never
 * receive mail (".invalid" is reserved). They never see or type it.
 */
const HIDDEN_DOMAIN = "no-email.flowhrms.invalid";

/** The Supabase sign-in address for a person with no email. */
export function hiddenSignInAddress(userId: string): string {
  return `${userId}@${HIDDEN_DOMAIN}`;
}

export function isHiddenSignInAddress(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${HIDDEN_DOMAIN}`);
}

/**
 * The address to hand Supabase for whatever the person typed, or null when
 * it leads to no sign-in.
 *
 * - an email: that email (trimmed, lower-cased). A hidden address typed as
 *   an email is refused: nobody is meant to sign in with one directly.
 * - an Indian mobile number: the user who has it (not a deleted one), and
 *   the address that user's Supabase sign-in really has, read from Supabase,
 *   so it works for people with a real email and for hidden-address people.
 * - anything else: null.
 */
export async function resolveSignInAddress(identifier: string): Promise<string | null> {
  const parsed = parseSignInIdentifier(identifier);
  if (parsed.kind === "email") {
    return isHiddenSignInAddress(parsed.email) ? null : parsed.email;
  }
  if (parsed.kind !== "mobile") return null;

  const user = await getDb().user.findFirst({
    where: { phone: parsed.phone, status: { not: "DELETED" } },
    select: { authUserId: true },
  });
  if (!user?.authUserId) return null;

  const admin = getSupabaseAdmin();
  if (!admin) return null;
  const { data, error } = await admin.auth.admin.getUserById(user.authUserId);
  if (error) return null;
  return data?.user?.email ?? null;
}
