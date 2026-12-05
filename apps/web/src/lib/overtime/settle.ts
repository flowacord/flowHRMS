import "server-only";

import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";

/**
 * Settle the whole company's open visits before overtime is read for
 * approvers or payroll (final review I4/I5): overtime past its cut-off
 * shows as finished, not "Running", and a request whose finish failed
 * earlier is finished now (settleAutoCheckOuts). There is no scheduler, so
 * the screens that read overtime run it. A failure is logged and never
 * stops the screen.
 */
export async function settleOvertimeQuietly(tenantId: string, timezone: string, now: Date = new Date()): Promise<void> {
  try {
    await settleAutoCheckOuts({ tenantId, timezone, now });
  } catch (error) {
    console.error("[overtime] could not settle open visits", { tenantId, error });
  }
}
