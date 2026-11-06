/**
 * The orphaned-file sweep from the command line: files in Cloudinary and the
 * private Storage buckets that no database row points at any more. The same
 * rules and guards as the scheduled job (POST /api/cron/orphan-files):
 * src/lib/storage/orphan-plan.ts decides, src/lib/storage/orphan-sweep.ts runs.
 *
 * ALWAYS A DRY RUN, unless BOTH `--delete` is passed AND the environment has
 * ORPHAN_CLEANUP_DELETE=on. Review a dry run's list before ever doing that
 * (docs/md/ACCOUNT-DELETION-RUNBOOK.md, "Orphaned-file cleanup (scheduled)").
 * A dry run only reads: the database's file columns, and the file lists of
 * Cloudinary and Storage. Nothing is removed and no audit event is written.
 *
 * Usage (from apps/web, with the database, Supabase and Cloudinary settings loaded):
 *   npx tsx --tsconfig scripts/tsconfig.json scripts/orphan-files.ts            (dry run)
 *   npx tsx --tsconfig scripts/tsconfig.json scripts/orphan-files.ts --json     (dry run, JSON)
 *   ORPHAN_CLEANUP_DELETE=on npx tsx --tsconfig scripts/tsconfig.json scripts/orphan-files.ts --delete
 *   optional: --grace-days <n> (at least 7), --limit <n> (orphans printed, default 5000)
 *
 * Prints counts, Cloudinary public ids and Storage paths — no file contents,
 * no names, emails or phone numbers.
 */
import { config as loadEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { createClient } from "@supabase/supabase-js";
import { v2 as cloudinary } from "cloudinary";
import { PrismaClient } from "../src/generated/prisma/client";
import {
  orphanSweepDeps,
  runOrphanSweep,
  type CloudinaryAdmin,
  type StorageAdmin,
} from "../src/lib/storage/orphan-sweep";
import { ORPHAN_DEFAULTS } from "../src/lib/storage/orphan-plan";

loadEnv({ path: [".env.local", ".env"], quiet: true });

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(`--${flag}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const asJson = process.argv.includes("--json");
const deleteFlag = process.argv.includes("--delete");
const deleteEnv = process.env.ORPHAN_CLEANUP_DELETE?.trim() === "on";
const deleteMode = deleteFlag && deleteEnv;
// Never shorter than the job's own grace period from the command line.
const graceDays = Math.max(ORPHAN_DEFAULTS.graceDays, Number(arg("grace-days") ?? ORPHAN_DEFAULTS.graceDays) || 0);
const listLimit = Math.max(1, Number(arg("limit") ?? 5000) || 5000);

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL! }),
});

function cloudinaryClient(): CloudinaryAdmin | null {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || "";
  const apiKey = process.env.CLOUDINARY_API_KEY || process.env.NEXT_PUBLIC_CLOUDINARY_API_KEY || "";
  const apiSecret = process.env.CLOUDINARY_API_SECRET || "";
  if (!cloudName || !apiKey || !apiSecret) return null;
  cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
  return cloudinary;
}

function storageClient(): StorageAdmin | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function main() {
  if (deleteFlag && !deleteEnv) {
    console.error("--delete was passed but ORPHAN_CLEANUP_DELETE is not 'on': running a DRY RUN instead.\n");
  }
  const clients = { cloudinary: cloudinaryClient(), storage: storageClient() };

  let report;
  if (deleteMode) {
    const deps = orphanSweepDeps(clients, db, async (input) => {
      await db.auditEvent.create({
        data: {
          tenantId: null,
          actorType: "SYSTEM",
          action: input.action,
          entityType: input.entityType,
          reason: input.reason,
          metadata: { ...input.metadata, from: "scripts/orphan-files.ts" },
        },
      });
    });
    report = await runOrphanSweep(deps, { deleteMode: true, graceDays });
  } else {
    // A dry run has no write path: no deleter is called and no audit event is written.
    const deps = orphanSweepDeps(clients, db);
    report = await runOrphanSweep(deps, { deleteMode: false, graceDays, orphanListLimit: listLimit });
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const line = (s = "") => console.log(s);
  line(
    report.mode === "delete"
      ? "DELETE RUN — orphaned files were removed (see counts below)."
      : "DRY RUN — nothing has been deleted.",
  );
  line(`Grace period ${report.graceDays} days · at most ${report.maxDeletes} deletions per run`);
  line(`Database file references read: ${report.references ?? "(read failed)"}`);
  if (report.counts) {
    const c = report.counts;
    line(`Files listed: ${c.listed} (outside our folders, never touched: ${c.outsideLayout})`);
    line(`  referenced (kept): ${c.referenced}`);
    line(`  younger than the grace period (kept): ${c.tooNew}`);
    line(`  ORPHANS: ${c.orphans}${c.overCap ? ` (${c.overCap} beyond this run's cap)` : ""}`);
    for (const [store, s] of Object.entries(report.byStore)) {
      line(`    ${store.padEnd(30)} ${String(s.orphans).padStart(6)} orphaned of ${s.files}`);
    }
  }
  if (!report.listingComplete) line("\n! The listing was not complete this run (a limit or an error): see notes.");
  if (report.notes.length) {
    line("\nNotes:");
    for (const n of report.notes) line(`  - ${n}`);
  }
  if (report.aborted) line(`\nREFUSED: ${report.aborted}`);
  if (report.deletion) {
    const d = report.deletion;
    line(`\nDeleted ${d.deleted}, already gone ${d.notFound}, failed ${d.failed}, referenced by the second look ${d.nowReferenced}` +
      (d.stoppedEarly ? " — stopped early after repeated failures" : ""));
    for (const f of d.failures) line(`  failed: ${f}`);
    line(report.auditRecorded ? "Audit event recorded." : "! No audit event was recorded.");
  }
  if (report.mode === "dry-run" && report.orphans.length) {
    line(`\nORPHANS (oldest first${report.orphansTruncated ? `, first ${report.orphans.length}` : ""}):`);
    for (const o of report.orphans) {
      const where = o.store === "cloudinary" ? `Cloudinary ${o.resourceType}/${o.deliveryType}` : `Storage ${o.bucket}`;
      line(`  ${o.createdAt ?? "?"}  ${where}: ${o.id}`);
    }
  }
}

main()
  .catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`ERROR: ${message.replace(/postgres(ql)?:\/\/\S*/gi, "[redacted]")}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
