"use server";

import { z } from "zod";
import { checkAccess } from "@/lib/authz/guard";
import { decideOvertime, type DecideResult } from "./service";

/**
 * Overtime server actions. The rules — who may decide, minutes, the first
 * decision wins — all live in ./service.ts, shared with the phone's API.
 * Deciding is by relationship (manager, department head) or company-wide
 * role, not by a permission, so only the module is checked here.
 */

const decideSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(["APPROVED", "REJECTED"]),
  minutes: z.number().int().min(0).max(24 * 60).optional(),
  reason: z.string().trim().max(500).optional(),
});

export async function decideOvertimeAction(
  input: z.input<typeof decideSchema>,
): Promise<DecideResult> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "That decision could not be read. Try again." };
  }

  const { session, decision } = await checkAccess({ module: "ATTENDANCE" });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }

  return decideOvertime(session, parsed.data);
}
