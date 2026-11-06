import { refuseCron } from "@/lib/cron/auth";
import { runOrphanFileSweep } from "@/lib/storage/orphans";

export const dynamic = "force-dynamic";

/**
 * POST /api/cron/orphan-files — the weekly orphaned-file sweep
 * (lib/storage/orphans.ts; ACCOUNT-DELETION-RUNBOOK.md, "Orphaned-file
 * cleanup (scheduled)"). Finds files in Cloudinary and the private Storage
 * buckets that no database row points at any more.
 *
 * A dry run unless ORPHAN_CLEANUP_DELETE=on: the answer then lists the
 * orphans found (ids and paths only, at most 200) for review. In delete
 * mode it answers counts only.
 *
 * Not signed in: `Authorization: Bearer <CRON_SECRET>` (lib/cron/auth.ts).
 */
export async function POST(req: Request) {
  const refused = refuseCron(req);
  if (refused) return refused;
  try {
    const report = await runOrphanFileSweep();
    const body = {
      ok: report.aborted === null,
      ...report,
      // A deletion run reports counts, not the files.
      orphans: report.mode === "dry-run" ? report.orphans : undefined,
      deletion: report.deletion ? { ...report.deletion, failures: undefined } : null,
    };
    console.log(
      "[ORPHAN_FILES_CRON]",
      JSON.stringify({
        mode: report.mode,
        aborted: report.aborted,
        counts: report.counts,
        deleted: report.deletion?.deleted ?? 0,
        failed: report.deletion?.failed ?? 0,
        listingComplete: report.listingComplete,
      }),
    );
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[ORPHAN_FILES_CRON]", message.replace(/postgres(ql)?:\/\/\S*/gi, "[redacted]").slice(0, 300));
    return Response.json({ ok: false, error: "The orphaned-file sweep failed." }, { status: 500 });
  }
}
