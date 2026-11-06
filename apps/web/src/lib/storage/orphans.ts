import "server-only";

import { v2 as cloudinary } from "cloudinary";
// Imported for its side effect too: it configures the cloudinary singleton.
import { isCloudinaryConfigured } from "@/lib/cloudinary/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getDb } from "@/lib/db";
import { recordSystemAuditEvent } from "@/lib/audit";
import {
  orphanSweepDeps,
  runOrphanSweep,
  type CloudinaryAdmin,
  type OrphanSweepReport,
  type StorageAdmin,
} from "./orphan-sweep";

/**
 * The scheduled orphaned-file sweep, on the server (POST /api/cron/orphan-files).
 *
 * A DRY RUN unless deletion is switched on with ORPHAN_CLEANUP_DELETE=on —
 * the owner's standing rule: no bulk deletion runs in production until its
 * dry-run output has been reviewed and approved. Rules: orphan-plan.ts;
 * the run itself: orphan-sweep.ts; how to operate it:
 * docs/md/ACCOUNT-DELETION-RUNBOOK.md, "Orphaned-file cleanup (scheduled)".
 */

/** Deletion is on only with exactly ORPHAN_CLEANUP_DELETE=on. */
export function orphanDeletionEnabled(): boolean {
  return process.env.ORPHAN_CLEANUP_DELETE?.trim() === "on";
}

export async function runOrphanFileSweep(): Promise<OrphanSweepReport> {
  const cloudinaryClient: CloudinaryAdmin | null = isCloudinaryConfigured() ? cloudinary : null;
  const storageClient: StorageAdmin | null = getSupabaseAdmin();
  const clients = { cloudinary: cloudinaryClient, storage: storageClient };
  const deps = orphanSweepDeps(clients, getDb(), (input) => recordSystemAuditEvent(null, input));
  return runOrphanSweep(deps, { deleteMode: orphanDeletionEnabled(), orphanListLimit: 200 });
}
