import "server-only";

import { createClient } from "@supabase/supabase-js";
import { getDb } from "@/lib/db";

/**
 * The sign-in an earlier, failed sign-up left behind, if `password` opens it.
 *
 * The app's sign-up (POST /api/v1/auth/sign-up) makes the Supabase sign-in
 * first and the company second. When the company can't be set up, the
 * sign-in is kept (a request never deletes a sign-in identity), so without
 * this one failure refuses the address for good: sign-up says it already
 * exists, and signing in finds no FlowHRMS account.
 *
 * It is used again only when both hold:
 * - the password typed now signs in to it, through Supabase's own password
 *   check — nothing about it is changed or bypassed; and
 * - no FlowHRMS user is linked to it, so it gives access to nothing yet.
 *
 * Returns its id, or null (wrong password, unconfirmed, already linked, or
 * Supabase unreachable) — and the caller then refuses as before.
 */
export async function leftOverSignIn(email: string, password: string): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  try {
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    const id = error ? null : data?.user?.id;
    if (!id) return null;
    const linked = await getDb().user.findFirst({ where: { authUserId: id }, select: { id: true } });
    return linked ? null : id;
  } catch {
    return null;
  }
}
