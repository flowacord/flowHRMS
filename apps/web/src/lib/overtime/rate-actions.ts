"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/authz/guard";
import { saveOvertimeRates, type RateRow, type RatesResult } from "./rates";

/** Per-person overtime rates (Settings → Attendance). */
export async function saveOvertimeRatesAction(input: { rates: RateRow[] }): Promise<RatesResult> {
  const { session, decision } = await checkAccess({
    module: "ATTENDANCE",
    permission: "policy.edit",
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "You don't have access to this." };
  }
  const result = await saveOvertimeRates(session, input?.rates);
  if (result.ok) revalidatePath("/admin/settings/attendance");
  return result;
}
