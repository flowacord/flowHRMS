/**
 * The orphaned-file sweep: list what is stored, read what the database
 * points at, plan (lib/storage/orphan-plan.ts), and — only in delete mode —
 * remove the orphans. Every outside thing (Cloudinary, Supabase Storage,
 * the database, the audit log) is passed in, so the same lines run in the
 * scheduled job (lib/storage/orphans.ts, POST /api/cron/orphan-files), on
 * the command line (scripts/orphan-files.ts) and in the tests. No
 * "server-only" here for that reason; it holds no secret of its own.
 *
 * Order matters, for safety:
 *   1. list the files;
 *   2. THEN read the references — a record saved meanwhile is seen;
 *   3. plan; refuse outright if the plan looks wrong (orphan-plan.ts);
 *   4. delete mode only: read the references AGAIN and drop any file that
 *      is now referenced; then delete, oldest first, at most the cap, and
 *      stop after repeated failures;
 *   5. delete mode only: one platform audit event with the counts.
 */

import type { PrismaClient } from "@/generated/prisma/client";
import {
  CLOUDINARY_ROOT,
  ORPHAN_BUCKETS,
  ORPHAN_DEFAULTS,
  cloudinaryLayoutOk,
  collectReferences,
  describeOrphan,
  isReferenced,
  planOrphanSweep,
  storageLayoutOk,
  type FileReferences,
  type ListedFile,
  type OrphanPlan,
} from "./orphan-plan";

// ------------------------------------------------------------ the outside world

/** The parts of cloudinary.v2 the sweep uses. */
export interface CloudinaryAdmin {
  api: { resources(options: Record<string, unknown>): Promise<unknown> };
  uploader: { destroy(publicId: string, options: Record<string, unknown>): Promise<unknown> };
}

interface StorageListItem {
  name: string;
  id: string | null;
  created_at?: string | null;
}

/** The parts of a Supabase service-role client the sweep uses. */
export interface StorageAdmin {
  storage: {
    from(bucket: string): {
      list(
        prefix: string,
        options: { limit: number; offset: number; sortBy: { column: string; order: string } },
      ): Promise<{ data: StorageListItem[] | null; error: unknown }>;
      remove(paths: string[]): Promise<{ data: unknown[] | null; error: unknown }>;
    };
  };
}

/** The tables holding file columns (orphan-plan.ts FILE_REFERENCE_COLUMNS). */
export type ReferenceDb = Pick<
  PrismaClient,
  "tenant" | "tenantMembership" | "employeeDocument" | "expenseReceipt" | "proofFile" | "fieldVisit"
>;

export interface OrphanAuditInput {
  action: string;
  entityType: string;
  reason?: string;
  metadata: Record<string, unknown>;
}

export type DeleteOutcome = "deleted" | "not_found" | "failed";

export interface ListingResult {
  files: ListedFile[];
  /** False when a cap was reached or a listing call failed. */
  complete: boolean;
  notes: string[];
}

export const LISTING_LIMITS = {
  /** Cloudinary Admin API calls per run (the free plan allows 500 an hour). */
  cloudinaryCalls: 120,
  /** Storage list calls per run (one per folder page). */
  storageCalls: 4000,
  /** Files listed per run, all stores together. */
  files: 60_000,
} as const;

function reason(err: unknown): string {
  const e = err as { error?: { message?: string; http_code?: number }; message?: string };
  const text = e?.error?.message ?? e?.message ?? String(err);
  // Never let a database connection string through to a log or report.
  return text.replace(/postgres(ql)?:\/\/\S*/gi, "[redacted]").slice(0, 200);
}

// ------------------------------------------------------------------- listing

const CLOUDINARY_RESOURCE_TYPES = ["image", "raw", "video"] as const;
/** "authenticated" is what we upload now; "upload" and "private" in case of older files. */
const CLOUDINARY_DELIVERY_TYPES = ["authenticated", "upload", "private"] as const;

/**
 * Every Cloudinary file under flowhrms/ (or under `prefix`, a folder inside
 * it — one company's, when a company is deleted), of every kind, page by page.
 */
export async function listCloudinaryFiles(
  cld: CloudinaryAdmin,
  limits: { calls: number; files: number } = { calls: LISTING_LIMITS.cloudinaryCalls, files: LISTING_LIMITS.files },
  prefix: string = CLOUDINARY_ROOT,
): Promise<ListingResult> {
  const files: ListedFile[] = [];
  const notes: string[] = [];
  let complete = true;
  let calls = 0;
  if (!prefix.startsWith(CLOUDINARY_ROOT) || prefix.includes("..")) {
    return { files, complete: false, notes: [`Cloudinary: refused to list outside ${CLOUDINARY_ROOT}.`] };
  }
  for (const resourceType of CLOUDINARY_RESOURCE_TYPES) {
    for (const deliveryType of CLOUDINARY_DELIVERY_TYPES) {
      let cursor: string | undefined;
      do {
        if (calls >= limits.calls || files.length >= limits.files) {
          complete = false;
          notes.push(`Cloudinary: stopped at the per-run listing limit (${calls} calls, ${files.length} files).`);
          return { files, complete, notes };
        }
        calls += 1;
        let page: { resources?: Array<Record<string, unknown>>; next_cursor?: string };
        try {
          page = (await cld.api.resources({
            resource_type: resourceType,
            type: deliveryType,
            prefix,
            max_results: 500,
            ...(cursor ? { next_cursor: cursor } : {}),
          })) as typeof page;
        } catch (err) {
          complete = false;
          notes.push(`Cloudinary ${resourceType}/${deliveryType}: listing failed (${reason(err)}).`);
          break;
        }
        for (const r of page.resources ?? []) {
          const publicId = typeof r.public_id === "string" ? r.public_id : "";
          if (!publicId.startsWith(prefix)) continue;
          files.push({
            store: "cloudinary",
            id: publicId,
            // The type Cloudinary reports for the file itself — destroy() must be told it.
            resourceType: (r.resource_type as ListedFile["resourceType"]) ?? resourceType,
            deliveryType: (r.type as ListedFile["deliveryType"]) ?? deliveryType,
            createdAt: typeof r.created_at === "string" ? r.created_at : null,
          });
        }
        cursor = typeof page.next_cursor === "string" && page.next_cursor ? page.next_cursor : undefined;
      } while (cursor);
    }
  }
  return { files, complete, notes };
}

/**
 * Every object in one private bucket, folder by folder (folders have no id).
 * `root` starts the walk in one folder — a company's id, when it is deleted.
 */
export async function listStorageFiles(
  admin: StorageAdmin,
  bucket: string,
  budget: { calls: number; files: number },
  root = "",
): Promise<ListingResult> {
  const files: ListedFile[] = [];
  const notes: string[] = [];
  let complete = true;
  const PAGE = 1000;
  const MAX_DEPTH = 4; // expense-receipts: company/person/draft/file
  if (root.includes("..") || root.startsWith("/")) {
    return { files, complete: false, notes: [`Storage ${bucket}: refused to list "${root}".`] };
  }
  const queue: Array<{ prefix: string; depth: number }> = [
    { prefix: root, depth: root ? root.split("/").length : 0 },
  ];
  const api = admin.storage.from(bucket);
  while (queue.length > 0) {
    const { prefix, depth } = queue.shift()!;
    for (let offset = 0; ; offset += PAGE) {
      if (budget.calls <= 0 || budget.files <= 0) {
        notes.push(`Storage ${bucket}: stopped at the per-run listing limit.`);
        return { files, complete: false, notes };
      }
      budget.calls -= 1;
      let data: StorageListItem[] | null;
      try {
        const res = await api.list(prefix, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
        if (res.error) throw res.error;
        data = res.data;
      } catch (err) {
        complete = false;
        notes.push(`Storage ${bucket}: listing "${prefix || "/"}" failed (${reason(err)}).`);
        break;
      }
      for (const item of data ?? []) {
        if (!item?.name) continue;
        const path = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.id === null || item.id === undefined) {
          if (depth + 1 < MAX_DEPTH) queue.push({ prefix: path, depth: depth + 1 });
          continue;
        }
        files.push({ store: "storage", bucket, id: path, createdAt: item.created_at ?? null });
        budget.files -= 1;
      }
      if ((data ?? []).length < PAGE) break;
    }
  }
  return { files, complete, notes };
}

/** Cloudinary (when set up) and every private bucket (when set up). */
export async function listAllFiles(clients: {
  cloudinary: CloudinaryAdmin | null;
  storage: StorageAdmin | null;
}): Promise<ListingResult> {
  const out: ListingResult = { files: [], complete: true, notes: [] };
  const add = (r: ListingResult) => {
    out.files.push(...r.files);
    out.complete &&= r.complete;
    out.notes.push(...r.notes);
  };
  if (clients.cloudinary) add(await listCloudinaryFiles(clients.cloudinary));
  else out.notes.push("Cloudinary isn't configured here: its files were not looked at.");
  if (clients.storage) {
    const budget = { calls: LISTING_LIMITS.storageCalls, files: LISTING_LIMITS.files - out.files.length };
    for (const bucket of ORPHAN_BUCKETS) add(await listStorageFiles(clients.storage, bucket, budget));
  } else {
    out.notes.push("Supabase Storage isn't configured here: its files were not looked at.");
  }
  return out;
}

// --------------------------------------------------------------- references

/** Read a whole table in pages, by id. */
async function pageAll<T extends { id: string }>(
  page: (args: { take: number; cursor?: { id: string }; skip?: number }) => Promise<T[]>,
): Promise<T[]> {
  const TAKE = 5000;
  const out: T[] = [];
  let after: string | undefined;
  for (;;) {
    const rows = await page(after ? { take: TAKE, cursor: { id: after }, skip: 1 } : { take: TAKE });
    out.push(...rows);
    if (rows.length < TAKE) return out;
    after = rows[rows.length - 1].id;
  }
}

/**
 * Every value in every file column (orphan-plan.ts FILE_REFERENCE_COLUMNS),
 * with nothing filtered out: deleted-looking companies, inactive people and
 * Flowacord support members included (lib/db.ts hides SUPPORT members from
 * reads that don't name them, so this one names them). Throws on any error:
 * the caller must then delete nothing.
 */
export async function readFileReferences(db: ReferenceDb): Promise<FileReferences> {
  const values: Array<string | null> = [];
  const order = { id: "asc" as const };

  for (const t of await pageAll((p) =>
    db.tenant.findMany({ ...p, orderBy: order, select: { id: true, logoPath: true, splashPath: true, idCardBackgroundPath: true } }),
  )) {
    values.push(t.logoPath, t.splashPath, t.idCardBackgroundPath);
  }
  for (const m of await pageAll((p) =>
    db.tenantMembership.findMany({
      ...p,
      orderBy: order,
      // Names SUPPORT, so the hide-support-members filter (lib/db.ts) lets every row through.
      where: { photoPath: { not: null }, OR: [{ status: "SUPPORT" }, { status: { not: "SUPPORT" } }] },
      select: { id: true, photoPath: true },
    }),
  )) {
    values.push(m.photoPath);
  }
  for (const d of await pageAll((p) => db.employeeDocument.findMany({ ...p, orderBy: order, select: { id: true, path: true } }))) {
    values.push(d.path);
  }
  for (const r of await pageAll((p) => db.expenseReceipt.findMany({ ...p, orderBy: order, select: { id: true, path: true } }))) {
    values.push(r.path);
  }
  for (const f of await pageAll((p) => db.proofFile.findMany({ ...p, orderBy: order, select: { id: true, path: true } }))) {
    values.push(f.path);
  }
  for (const v of await pageAll((p) =>
    db.fieldVisit.findMany({ ...p, orderBy: order, where: { photoPath: { not: null } }, select: { id: true, photoPath: true } }),
  )) {
    values.push(v.photoPath);
  }
  return collectReferences(values);
}

// ------------------------------------------------------------------ deleting

/**
 * Remove one orphan, from the store it was listed in. Cloudinary is told the
 * file's own resource and delivery type — our files are "authenticated", and
 * destroy() asked as "upload" answers "not found" and leaves the file. The
 * layout is checked again here: nothing outside our folders is ever removed.
 */
export async function deleteOrphanFile(
  file: ListedFile,
  clients: { cloudinary: CloudinaryAdmin | null; storage: StorageAdmin | null },
): Promise<DeleteOutcome> {
  try {
    if (file.store === "cloudinary") {
      if (!clients.cloudinary || !file.resourceType || !file.deliveryType || !cloudinaryLayoutOk(file.id)) {
        return "failed";
      }
      const res = (await clients.cloudinary.uploader.destroy(file.id, {
        resource_type: file.resourceType,
        type: file.deliveryType,
        invalidate: true,
      })) as { result?: string } | undefined;
      if (res?.result === "ok") return "deleted";
      if (res?.result === "not found") return "not_found";
      return "failed";
    }
    if (!clients.storage || !file.bucket || !storageLayoutOk(file.bucket, file.id)) return "failed";
    const { data, error } = await clients.storage.storage.from(file.bucket).remove([file.id]);
    if (error) return "failed";
    return data && data.length > 0 ? "deleted" : "not_found";
  } catch {
    return "failed";
  }
}

// --------------------------------------------------------------------- the run

export interface SweepDeps {
  listFiles: () => Promise<ListingResult>;
  readReferences: () => Promise<FileReferences>;
  deleteFile: (file: ListedFile) => Promise<DeleteOutcome>;
  /** Called once per deletion run (delete mode), never for a dry run. */
  audit?: (input: OrphanAuditInput) => Promise<void>;
  now?: () => Date;
}

export interface SweepOptions {
  /** True only when deletion is switched on (ORPHAN_CLEANUP_DELETE=on). Otherwise a dry run. */
  deleteMode: boolean;
  graceDays?: number;
  maxDeletes?: number;
  maxOrphanFraction?: number;
  /** How many orphans a dry-run report lists. */
  orphanListLimit?: number;
}

export interface OrphanSweepReport {
  mode: "dry-run" | "delete";
  startedAt: string;
  finishedAt: string;
  graceDays: number;
  maxDeletes: number;
  listingComplete: boolean;
  notes: string[];
  /** Non-empty file values read from the database; null when the read failed. */
  references: number | null;
  counts: OrphanPlan["counts"] | null;
  byStore: OrphanPlan["byStore"];
  /** Why nothing was deleted (or would be): null when the plan was sound. */
  aborted: string | null;
  deletion: {
    attempted: number;
    deleted: number;
    notFound: number;
    failed: number;
    /** Referenced by the time of the second look: kept. */
    nowReferenced: number;
    /** Stopped after repeated failures. */
    stoppedEarly: boolean;
    /** Ids that could not be removed (at most 20). */
    failures: string[];
  } | null;
  /** Dry run: the orphans found (ids and paths only), oldest first, capped. */
  orphans: Array<ReturnType<typeof describeOrphan>>;
  orphansTruncated: boolean;
  auditRecorded: boolean;
}

const STOP_AFTER_FAILURES = 10;

export async function runOrphanSweep(deps: SweepDeps, options: SweepOptions): Promise<OrphanSweepReport> {
  const now = deps.now ?? (() => new Date());
  const started = now();
  const graceDays = options.graceDays ?? ORPHAN_DEFAULTS.graceDays;
  const maxDeletes = options.maxDeletes ?? ORPHAN_DEFAULTS.maxDeletes;
  const listLimit = options.orphanListLimit ?? 500;
  const report: OrphanSweepReport = {
    mode: options.deleteMode ? "delete" : "dry-run",
    startedAt: started.toISOString(),
    finishedAt: started.toISOString(),
    graceDays,
    maxDeletes,
    listingComplete: false,
    notes: [],
    references: null,
    counts: null,
    byStore: {},
    aborted: null,
    deletion: null,
    orphans: [],
    orphansTruncated: false,
    auditRecorded: false,
  };

  const finish = async (): Promise<OrphanSweepReport> => {
    report.finishedAt = now().toISOString();
    if (options.deleteMode && deps.audit) {
      try {
        await deps.audit(orphanAuditInput(report));
        report.auditRecorded = true;
      } catch (err) {
        report.notes.push(`The audit event couldn't be written (${reason(err)}).`);
      }
    }
    return report;
  };

  // 1. What is stored.
  let listing: ListingResult;
  try {
    listing = await deps.listFiles();
  } catch (err) {
    report.aborted = `Listing the stored files failed (${reason(err)}): nothing was deleted.`;
    return finish();
  }
  report.listingComplete = listing.complete;
  report.notes.push(...listing.notes);

  // 2. What the database points at — read after the listing.
  let refs: FileReferences;
  try {
    refs = await deps.readReferences();
  } catch (err) {
    report.aborted = `Reading the database's file references failed (${reason(err)}): nothing was deleted.`;
    return finish();
  }
  report.references = refs.values;

  // 3. The plan.
  const plan = planOrphanSweep(listing.files, refs, {
    now: started,
    graceDays,
    maxDeletes,
    maxOrphanFraction: options.maxOrphanFraction,
  });
  report.counts = plan.counts;
  report.byStore = plan.byStore;
  report.aborted = plan.abort;

  if (!options.deleteMode) {
    report.orphans = plan.orphans.slice(0, listLimit).map(describeOrphan);
    report.orphansTruncated = plan.orphans.length > listLimit;
    return finish();
  }
  if (plan.abort || plan.toDelete.length === 0) return finish();

  // 4. A second look, then delete.
  let fresh: FileReferences;
  try {
    fresh = await deps.readReferences();
  } catch (err) {
    report.aborted = `Re-reading the database's file references failed (${reason(err)}): nothing was deleted.`;
    return finish();
  }
  if (fresh.values === 0) {
    report.aborted = "The second read of the database returned no file references: nothing was deleted.";
    return finish();
  }
  const deletion = { attempted: 0, deleted: 0, notFound: 0, failed: 0, nowReferenced: 0, stoppedEarly: false, failures: [] as string[] };
  report.deletion = deletion;
  let failedInARow = 0;
  for (const file of plan.toDelete) {
    if (isReferenced(file, fresh)) {
      deletion.nowReferenced += 1;
      continue;
    }
    if (failedInARow >= STOP_AFTER_FAILURES) {
      deletion.stoppedEarly = true;
      break;
    }
    deletion.attempted += 1;
    const outcome = await deps.deleteFile(file);
    if (outcome === "deleted") {
      deletion.deleted += 1;
      failedInARow = 0;
    } else if (outcome === "not_found") {
      deletion.notFound += 1;
      failedInARow = 0;
    } else {
      deletion.failed += 1;
      failedInARow += 1;
      if (deletion.failures.length < 20) {
        deletion.failures.push(file.store === "cloudinary" ? file.id : `${file.bucket}/${file.id}`);
      }
    }
  }
  return finish();
}

/** The platform audit event for a deletion run: counts only, no paths. */
export function orphanAuditInput(report: OrphanSweepReport): OrphanAuditInput {
  return {
    action: "storage.orphan_files_swept",
    entityType: "storage",
    reason: report.aborted ?? undefined,
    metadata: {
      mode: report.mode,
      graceDays: report.graceDays,
      maxDeletes: report.maxDeletes,
      listingComplete: report.listingComplete,
      references: report.references,
      listed: report.counts?.listed ?? null,
      referenced: report.counts?.referenced ?? null,
      orphans: report.counts?.orphans ?? null,
      overCap: report.counts?.overCap ?? null,
      deleted: report.deletion?.deleted ?? 0,
      notFound: report.deletion?.notFound ?? 0,
      failed: report.deletion?.failed ?? 0,
      nowReferenced: report.deletion?.nowReferenced ?? 0,
      stoppedEarly: report.deletion?.stoppedEarly ?? false,
      aborted: report.aborted !== null,
      startedAt: report.startedAt,
      finishedAt: report.finishedAt,
    },
  };
}

/** The wiring both the server and the script use. */
export function orphanSweepDeps(
  clients: { cloudinary: CloudinaryAdmin | null; storage: StorageAdmin | null },
  db: ReferenceDb,
  audit?: SweepDeps["audit"],
): SweepDeps {
  return {
    listFiles: () => listAllFiles(clients),
    readReferences: () => readFileReferences(db),
    deleteFile: (file) => deleteOrphanFile(file, clients),
    audit,
  };
}
