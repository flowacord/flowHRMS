import { refuseCron } from "@/lib/cron/auth";
import { purgeClosedAccounts } from "@/lib/privacy/account-closure";

export const dynamic = "force-dynamic";

/**
 * POST /api/cron/account-purge — erases accounts closed more than 90 days
 * ago, and a deleted company's security logs once a year old
 * (lib/privacy/account-closure.ts). Scheduled twice a week
 * (ACCOUNT-DELETION-RUNBOOK.md §8).
 *
 * Credential: `Authorization: Bearer <CRON_SECRET>` (lib/cron/auth.ts).
 * Body `{"dryRun": true}` counts what is due and changes nothing. Answers
 * with counts only — never a name, email or id.
 */
export async function POST(req: Request) {
  const refused = refuseCron(req);
  if (refused) return refused;
  let dryRun = false;
  try {
    const body = (await req.json()) as { dryRun?: unknown };
    dryRun = body?.dryRun === true;
  } catch {
    // No body: a real run.
  }
  try {
    const report = await purgeClosedAccounts({ dryRun });
    return Response.json({ ok: true, ...report }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[ACCOUNT_PURGE_CRON]", err instanceof Error ? err.message : err);
    return Response.json({ ok: false, error: "Account purge failed." }, { status: 500 });
  }
}
