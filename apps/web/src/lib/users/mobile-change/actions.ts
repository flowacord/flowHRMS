"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAppSession, getOwnSession } from "@/lib/auth/session";
import { requireSession } from "@/lib/authz/guard";
import {
  decideMobileChange,
  raiseMobileChange,
  type DecideMobileChangeResult,
  type RaiseMobileChangeResult,
} from "./service";

/**
 * Number-change requests — the server actions (spec 2026-12-05-mobile-number
 * §6). Only who is asking is worked out here, from the session; every rule
 * lives in ./service.ts, ./policy.ts and lib/authz/approvals.ts. Nothing
 * but ids, the new number, the reason and the decision comes from the
 * client.
 */

const raiseSchema = z.object({
  targetUserId: z.string().uuid(),
  newPhone: z.string().max(40),
  reason: z.string().max(2000),
});

export async function raiseMobileChangeAction(
  input: z.input<typeof raiseSchema>,
): Promise<RaiseMobileChangeResult> {
  const parsed = raiseSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That request could not be read. Try again." };

  const session = await requireSession();
  const result = await raiseMobileChange(session, parsed.data);
  if (result.ok) {
    revalidatePath("/account");
    revalidatePath("/admin/employees");
  }
  return result;
}

const decideSchema = z.object({
  requestId: z.string().uuid(),
  tenantId: z.string().uuid(),
  decision: z.enum(["APPROVED", "REJECTED"]),
  note: z.string().max(2000).optional(),
});

/**
 * Decide one company's vote. Someone in that company decides through their
 * company session; a Flowacord platform admin decides a platform item
 * (nobody in the company may) with the vote's tenantId — checked on the
 * server, from their own session, never from the input.
 */
export async function decideMobileChangeAction(
  input: z.input<typeof decideSchema>,
): Promise<DecideMobileChangeResult> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That decision could not be read. Try again." };

  const app = await getAppSession();
  // A company decision passes the same checks as everything else in it
  // (consent, a paused company); requireSession redirects otherwise.
  const session = app && app.tenant.id === parsed.data.tenantId ? await requireSession() : null;
  const own = await getOwnSession();
  const platformAdmin = own?.user.isPlatformAdmin ? { userId: own.user.id } : null;
  if (!session && !platformAdmin) return { ok: false, error: "You can't decide this request." };

  const result = await decideMobileChange({ session, platformAdmin }, parsed.data);
  if (result.ok) {
    revalidatePath("/mobile-changes");
    revalidatePath("/platform");
  }
  return result;
}
