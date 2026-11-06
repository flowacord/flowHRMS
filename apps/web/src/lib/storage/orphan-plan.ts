/**
 * Which stored files nothing points at any more — "orphans" — and which of
 * them a sweep may delete. Pure: no database, no SDK, no secret, so the
 * command-line dry run (scripts/orphan-files.ts) and the tests use exactly
 * the rules the scheduled job uses (lib/storage/orphan-sweep.ts runs them,
 * lib/storage/orphans.ts wires them up on the server).
 *
 * How files get orphaned: a document deleted before 5 Nov 2026 (the delete
 * route did not remove its file then); an upload whose record was never
 * saved (the phone uploads first, then saves — if saving fails the file
 * stays); a replaced photo or logo whose old file was not removed.
 *
 * A file is an ORPHAN only when ALL of these hold:
 *   1. it sits in our own layout — Cloudinary under `flowhrms/<company>/<folder>/…`
 *      (or the older `flowhrms/<folder>/<owner>/…`), Storage under the
 *      bucket's `<company>/…` layout (lib/storage/paths.ts, lib/media/bucket.ts).
 *      Anything else is never a candidate, whatever else is true;
 *   2. no database row refers to it (every file column: FILE_REFERENCE_COLUMNS);
 *   3. it is older than the grace period (default 7 days) by its own
 *      creation time — an upload whose record is still being saved is young.
 *
 * Matching is deliberately generous, so that doubt always KEEPS a file: a
 * Cloudinary file is kept if its public id is referenced by any link of any
 * kind; a Storage file is kept if its path is referenced from any column,
 * whichever bucket that column belongs to.
 *
 * And the sweep as a whole refuses to delete anything when the picture looks
 * wrong (the pattern of a bug, not of real orphans): no references at all
 * while files exist; references that match none of the listed files; more
 * than half of the files orphaned. Deletions per run are capped.
 */

import { CLOUDINARY_FOLDERS } from "@/lib/cloudinary/ref";

/** Every database column that stores a file path or one of our Cloudinary links. */
export const FILE_REFERENCE_COLUMNS = [
  "tenants.logoPath",
  "tenants.splashPath",
  "tenants.idCardBackgroundPath",
  "tenant_memberships.photoPath",
  "employee_documents.path",
  "expense_receipts.path",
  "proof_files.path",
  "field_visits.photoPath",
] as const;

/** The private Storage buckets the app writes to (scripts/storage-policy.ts BUCKETS). */
export const ORPHAN_BUCKETS = ["company-media", "employee-documents", "expense-receipts", "task-proof"] as const;
export type OrphanBucket = (typeof ORPHAN_BUCKETS)[number];

/** Our Cloudinary root: every public id we sign starts with it (lib/cloudinary/server.ts). */
export const CLOUDINARY_ROOT = "flowhrms/";

export const ORPHAN_DEFAULTS = {
  graceDays: 7,
  maxDeletes: 200,
  /** Above this share of the listed files orphaned, delete nothing: report. */
  maxOrphanFraction: 0.5,
  /** A single store (Cloudinary, one bucket) is held to the fraction only from this many files. */
  minFilesForStoreFraction: 20,
} as const;

export type OrphanStore = "cloudinary" | "storage";

/** One stored file, as its store lists it. */
export interface ListedFile {
  store: OrphanStore;
  /** Storage only. */
  bucket?: string;
  /** Cloudinary public id, or Storage object path within its bucket. */
  id: string;
  /** Cloudinary only: what destroy() must be told. */
  resourceType?: "image" | "raw" | "video";
  deliveryType?: "upload" | "authenticated" | "private";
  /** ISO time the store says the file was created. Unknown = never old enough. */
  createdAt: string | null;
}

/** Everything the database points at, normalised for matching. */
export interface FileReferences {
  /** Non-empty values read, across all columns. */
  values: number;
  /** Cloudinary public ids (with and without an extension, to be generous). */
  cloudinaryIds: Set<string>;
  /** Storage object paths, bucket-independent. */
  storagePaths: Set<string>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/;
const MEDIA_KINDS = new Set(["logo", "photos", "splash", "idcard", "visits"]);
const FOLDERS = new Set<string>(CLOUDINARY_FOLDERS);

/**
 * The public id(s) a stored link could mean, read from any res.cloudinary.com
 * link — whatever the cloud name in this environment, so a missing setting
 * can only make the sweep KEEP more. Empty for anything else.
 */
export function cloudinaryIdsFromLink(value: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return [];
  }
  if (!/(^|\.)cloudinary\.com$/i.test(parsed.hostname)) return [];
  let parts: string[];
  try {
    parts = parsed.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    parts = parsed.pathname.split("/").filter(Boolean);
  }
  const start = parts.indexOf("flowhrms");
  if (start < 0) return [];
  const tail = parts.slice(start).join("/");
  const ids = new Set([tail]);
  const dot = tail.lastIndexOf(".");
  if (dot > tail.lastIndexOf("/")) ids.add(tail.slice(0, dot));
  return [...ids];
}

/** Gather the stored values (any column, any order) into the sets the plan matches on. */
export function collectReferences(values: Iterable<string | null | undefined>): FileReferences {
  const refs: FileReferences = { values: 0, cloudinaryIds: new Set(), storagePaths: new Set() };
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (!value) continue;
    refs.values += 1;
    if (/^https?:\/\//i.test(value)) {
      for (const id of cloudinaryIdsFromLink(value)) refs.cloudinaryIds.add(id);
      continue;
    }
    // A bare value: a Storage path — or, conceivably, a bare public id. Keep both readings.
    refs.storagePaths.add(value.replace(/^\/+/, ""));
    if (value.startsWith(CLOUDINARY_ROOT)) refs.cloudinaryIds.add(value);
  }
  return refs;
}

function cleanSegments(id: string): string[] | null {
  if (!id || id.includes("..") || id.includes("\\") || id.startsWith("/") || id.endsWith("/")) return null;
  const parts = id.split("/");
  return parts.every((p) => p.length > 0 && p === p.trim()) ? parts : null;
}

/**
 * A Cloudinary public id in our layout:
 *   flowhrms/<companyId>/<folder>/<owner>/<file>   (server-signed, since 26-10-2026)
 *   flowhrms/<companyId>/<folder>/<file>           (signed without an owner)
 *   flowhrms/<folder>/<owner>/<file>               (older phone-signed uploads)
 */
export function cloudinaryLayoutOk(publicId: string): boolean {
  const parts = cleanSegments(publicId);
  if (!parts || parts[0] !== "flowhrms") return false;
  const nameOk = (p: string) => /^[^/]{1,255}$/.test(p) && !p.startsWith(".");
  if (UUID.test(parts[1] ?? "") && FOLDERS.has(parts[2] ?? "")) {
    if (parts.length === 4) return nameOk(parts[3]);
    return parts.length >= 5 && SEGMENT.test(parts[3]) && parts.slice(4).every(nameOk);
  }
  if (FOLDERS.has(parts[1] ?? "")) {
    return parts.length >= 4 && SEGMENT.test(parts[2]) && parts.slice(3).every(nameOk);
  }
  return false;
}

/**
 * A Storage path in its bucket's layout (lib/storage/paths.ts, lib/media/bucket.ts):
 *   company-media       <companyId>/<logo|photos|splash|idcard|visits>/<file>
 *   employee-documents  <companyId>/<membershipId>/<file>
 *   expense-receipts    <companyId>/<membershipId>/<draftId>/<file>
 *   task-proof          <companyId>/<taskId>/<file>
 * Storage's own ".emptyFolderPlaceholder" files never match.
 */
export function storageLayoutOk(bucket: string, path: string): boolean {
  const parts = cleanSegments(path);
  if (!parts || !UUID.test(parts[0])) return false;
  const file = parts[parts.length - 1];
  if (!FILE_NAME.test(file)) return false;
  switch (bucket) {
    case "company-media":
      return parts.length === 3 && MEDIA_KINDS.has(parts[1]);
    case "employee-documents":
    case "task-proof":
      return parts.length === 3 && UUID.test(parts[1]);
    case "expense-receipts":
      return parts.length === 4 && UUID.test(parts[1]) && UUID.test(parts[2]);
    default:
      return false;
  }
}

export function fileInLayout(file: ListedFile): boolean {
  if (file.store === "cloudinary") return cloudinaryLayoutOk(file.id);
  return Boolean(file.bucket) && (ORPHAN_BUCKETS as readonly string[]).includes(file.bucket!) &&
    storageLayoutOk(file.bucket!, file.id);
}

export function isReferenced(file: ListedFile, refs: FileReferences): boolean {
  if (file.store === "cloudinary") {
    if (refs.cloudinaryIds.has(file.id)) return true;
    const dot = file.id.lastIndexOf(".");
    return dot > file.id.lastIndexOf("/") && refs.cloudinaryIds.has(file.id.slice(0, dot));
  }
  return refs.storagePaths.has(file.id);
}

/** "cloudinary" or "storage:<bucket>": where a file lives, for counts. */
export function storeKey(file: ListedFile): string {
  return file.store === "cloudinary" ? "cloudinary" : `storage:${file.bucket ?? "?"}`;
}

export interface OrphanPlanOptions {
  now: Date;
  graceDays?: number;
  maxDeletes?: number;
  maxOrphanFraction?: number;
  minFilesForStoreFraction?: number;
}

export interface OrphanPlan {
  /** Why nothing may be deleted this run. Null when the plan is sound. */
  abort: string | null;
  counts: {
    listed: number;
    outsideLayout: number;
    inLayout: number;
    referenced: number;
    tooNew: number;
    orphans: number;
    /** Orphans beyond the per-run cap: left for the next run. */
    overCap: number;
  };
  /** Per store: in-layout files and orphans among them. */
  byStore: Record<string, { files: number; orphans: number }>;
  /** Every orphan, oldest first. */
  orphans: ListedFile[];
  /** The orphans a deletion run may remove: empty when aborted. */
  toDelete: ListedFile[];
}

/** Decide, from what is listed and what is referenced. Changes nothing. */
export function planOrphanSweep(
  files: ListedFile[],
  refs: FileReferences,
  options: OrphanPlanOptions,
): OrphanPlan {
  const graceDays = Math.max(1, options.graceDays ?? ORPHAN_DEFAULTS.graceDays);
  const maxDeletes = Math.max(0, Math.floor(options.maxDeletes ?? ORPHAN_DEFAULTS.maxDeletes));
  const maxFraction = options.maxOrphanFraction ?? ORPHAN_DEFAULTS.maxOrphanFraction;
  const minStoreFiles = options.minFilesForStoreFraction ?? ORPHAN_DEFAULTS.minFilesForStoreFraction;
  const cutoff = options.now.getTime() - graceDays * 24 * 60 * 60 * 1000;

  const counts = { listed: files.length, outsideLayout: 0, inLayout: 0, referenced: 0, tooNew: 0, orphans: 0, overCap: 0 };
  const byStore: OrphanPlan["byStore"] = {};
  const orphans: ListedFile[] = [];

  for (const file of files) {
    if (!fileInLayout(file)) {
      counts.outsideLayout += 1;
      continue;
    }
    counts.inLayout += 1;
    const store = (byStore[storeKey(file)] ??= { files: 0, orphans: 0 });
    store.files += 1;
    if (isReferenced(file, refs)) {
      counts.referenced += 1;
      continue;
    }
    const created = file.createdAt ? Date.parse(file.createdAt) : NaN;
    if (!Number.isFinite(created) || created > cutoff) {
      counts.tooNew += 1;
      continue;
    }
    store.orphans += 1;
    orphans.push(file);
  }
  orphans.sort((a, b) => Date.parse(a.createdAt!) - Date.parse(b.createdAt!));
  counts.orphans = orphans.length;

  let abort: string | null = null;
  if (counts.inLayout > 0 && refs.values === 0) {
    abort = "The database returned no file references at all while files exist: refusing to delete (it looks like a failed read, not real orphans).";
  } else if (counts.inLayout > 0 && counts.referenced === 0) {
    abort = `None of the ${counts.inLayout} listed files matched any of the ${refs.values} database references: refusing to delete (it looks like a matching bug, not real orphans).`;
  } else if (counts.inLayout > 0 && orphans.length / counts.inLayout > maxFraction) {
    abort = `${orphans.length} of ${counts.inLayout} listed files (${Math.round((orphans.length / counts.inLayout) * 100)}%) look orphaned — more than ${Math.round(maxFraction * 100)}%: refusing to delete. Review the list by hand.`;
  } else {
    for (const [key, s] of Object.entries(byStore)) {
      if (s.files >= minStoreFiles && s.orphans / s.files > maxFraction) {
        abort = `${s.orphans} of ${s.files} files in ${key} look orphaned — more than ${Math.round(maxFraction * 100)}%: refusing to delete. Review the list by hand.`;
        break;
      }
    }
  }

  const toDelete = abort ? [] : orphans.slice(0, maxDeletes);
  counts.overCap = abort ? 0 : orphans.length - toDelete.length;
  return { abort, counts, byStore, orphans, toDelete };
}

/** One orphan, as reported: where it is, never what is in it. */
export function describeOrphan(file: ListedFile) {
  return file.store === "cloudinary"
    ? { store: file.store, id: file.id, resourceType: file.resourceType, deliveryType: file.deliveryType, createdAt: file.createdAt }
    : { store: file.store, bucket: file.bucket, id: file.id, createdAt: file.createdAt };
}
