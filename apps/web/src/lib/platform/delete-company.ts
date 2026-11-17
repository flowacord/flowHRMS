import "server-only";

import { v2 as cloudinary } from "cloudinary";
import type { PrismaClient } from "@/generated/prisma/client";
// Imported for its side effect too: it configures the cloudinary singleton.
import { isCloudinaryConfigured } from "@/lib/cloudinary/server";
import { isCloudinaryFolder, parseOurCloudinaryUrl } from "@/lib/cloudinary/ref";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getDb } from "@/lib/db";
import { CLOUDINARY_ROOT, ORPHAN_BUCKETS, type ListedFile } from "@/lib/storage/orphan-plan";
import {
  deleteOrphanFile,
  listCloudinaryFiles,
  listStorageFiles,
  type CloudinaryAdmin,
  type StorageAdmin,
} from "@/lib/storage/orphan-sweep";
import { purgeTenant } from "./purge";

/**
 * Delete a company from everywhere: the platform's Delete button
 * (deleteCompanyAction in ./actions.ts, behind the code emailed to
 * Flowacord). In this order:
 *
 * 1. Note every file the company's records point at — once the rows are
 *    gone, nothing says which files were theirs.
 * 2. Delete the rows (purge.ts): one transaction, so it can't half-delete.
 *    If it fails, nothing has changed and nothing below runs.
 * 3. Delete the sign-ins (Supabase Auth) of the people left in no other
 *    company. Platform admins and Flowacord support are never touched.
 * 4. Delete the files: the noted ones, then whatever is still in the
 *    company's own folders (Storage <companyId>/…, Cloudinary
 *    flowhrms/<companyId>/…). Each one is checked against our folder
 *    layout first (orphan-sweep.ts deleteOrphanFile).
 *
 * Kept, as published (/delete-account, Privacy Policy): payment records,
 * consent records and data requests (evidence), and the security log —
 * detached, and removed a year later by the account-purge job.
 *
 * A file or sign-in that can't be removed now doesn't undo the delete: the
 * report counts it, the audit record keeps it, and an unreferenced file is
 * listed by the weekly orphaned-file sweep.
 */

/** A file one of the company's records points at, and the bucket it would be in. */
export interface CompanyFile {
  path: string;
  bucket: string;
}

export interface DeleteCompanyDeps {
  db: PrismaClient;
  cloudinary: CloudinaryAdmin | null;
  storage: StorageAdmin | null;
  /** Null when Supabase isn't configured here. */
  deleteSignIn: ((authUserId: string) => Promise<"deleted" | "not_found" | "failed">) | null;
}

export interface DeleteCompanyReport {
  memberships: number;
  usersRemoved: number;
  auditEventsKept: number;
  signIns: { deleted: number; alreadyGone: number; failed: string[] };
  files: { deleted: number; alreadyGone: number; failed: number; notOurs: number; notes: string[] };
}

/** The most files one delete removes; the rest are left to the orphan sweep. */
export const COMPANY_FILE_LIMIT = 3000;
const PARALLEL = 8;

/**
 * Every file the company's rows point at, and the ids its older Cloudinary
 * uploads were filed under (flowhrms/<folder>/<ownerId>/…, before 26 Oct 2026).
 */
export async function companyFiles(
  db: PrismaClient,
  tenantId: string,
): Promise<{ files: CompanyFile[]; ownerIds: Set<string> }> {
  const files: CompanyFile[] = [];
  const ownerIds = new Set<string>([tenantId]);
  const add = (path: string | null | undefined, bucket: string) => {
    if (path) files.push({ path, bucket });
  };

  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { logoPath: true, splashPath: true, idCardBackgroundPath: true },
  });
  add(tenant?.logoPath, "company-media");
  add(tenant?.splashPath, "company-media");
  add(tenant?.idCardBackgroundPath, "company-media");

  const members = await db.tenantMembership.findMany({
    // Names SUPPORT, so the hide-support-members filter (lib/db.ts) lets every row through.
    where: { tenantId, OR: [{ status: "SUPPORT" }, { status: { not: "SUPPORT" } }] },
    select: { id: true, photoPath: true },
  });
  for (const m of members) {
    ownerIds.add(m.id);
    add(m.photoPath, "company-media");
  }
  for (const d of await db.employeeDocument.findMany({ where: { tenantId }, select: { path: true } })) {
    add(d.path, "employee-documents");
  }
  for (const r of await db.expenseReceipt.findMany({ where: { tenantId }, select: { path: true, claimId: true } })) {
    ownerIds.add(r.claimId);
    add(r.path, "expense-receipts");
  }
  for (const f of await db.proofFile.findMany({
    where: { proof: { tenantId } },
    select: { path: true, proof: { select: { taskId: true } } },
  })) {
    ownerIds.add(f.proof.taskId);
    add(f.path, "task-proof");
  }
  for (const v of await db.fieldVisit.findMany({
    where: { tenantId, photoPath: { not: null } },
    select: { id: true, tripId: true, photoPath: true },
  })) {
    ownerIds.add(v.id);
    ownerIds.add(v.tripId);
    add(v.photoPath, "company-media");
  }
  return { files, ownerIds };
}

/**
 * The stored file as a listed one, if it is this company's: a Storage path
 * in its folder, or a file on our Cloudinary account in its folder (or an
 * older upload filed under one of its records). Anything else — a link to
 * another site, a seed's placeholder — is not ours to delete.
 */
export function companyFileToListed(file: CompanyFile, tenantId: string, ownerIds: Set<string>): ListedFile | null {
  if (/^https?:\/\//.test(file.path)) {
    const ref = parseOurCloudinaryUrl(file.path);
    if (!ref) return null;
    const parts = ref.publicId.split("/");
    const inCompany = parts[1] === tenantId;
    const olderUpload = isCloudinaryFolder(parts[1]) && ownerIds.has(parts[2] ?? "");
    if (!inCompany && !olderUpload) return null;
    return {
      store: "cloudinary",
      id: ref.publicId,
      resourceType: ref.resourceType,
      deliveryType: ref.deliveryType,
      createdAt: null,
    };
  }
  if (!file.path.startsWith(`${tenantId}/`) || file.path.includes("..")) return null;
  return { store: "storage", bucket: file.bucket, id: file.path, createdAt: null };
}

const key = (f: ListedFile) => `${f.store}:${f.bucket ?? ""}:${f.id}`;

export async function deleteCompanyEverywhere(deps: DeleteCompanyDeps, tenantId: string): Promise<DeleteCompanyReport> {
  const exists = await deps.db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
  if (!exists) throw new Error("COMPANY_NOT_FOUND");

  // 1. What the records point at, before they go.
  const { files: referenced, ownerIds } = await companyFiles(deps.db, tenantId);

  // 2. The rows. Throws (and changes nothing) if the transaction fails.
  const purged = await purgeTenant(deps.db, tenantId);

  const report: DeleteCompanyReport = {
    memberships: purged.memberships,
    usersRemoved: purged.orphanedUsersRemoved,
    auditEventsKept: purged.auditEventsKept,
    signIns: { deleted: 0, alreadyGone: 0, failed: [] },
    files: { deleted: 0, alreadyGone: 0, failed: 0, notOurs: 0, notes: [] },
  };

  // 3. Sign-ins of the people who are now in no company.
  for (const authUserId of purged.removedAuthUserIds) {
    if (!deps.deleteSignIn) {
      report.signIns.failed.push(authUserId);
      continue;
    }
    const outcome = await deps.deleteSignIn(authUserId).catch(() => "failed" as const);
    if (outcome === "deleted") report.signIns.deleted += 1;
    else if (outcome === "not_found") report.signIns.alreadyGone += 1;
    else report.signIns.failed.push(authUserId);
  }

  // 4. Files: the referenced ones, then the company's folders.
  const queue: ListedFile[] = [];
  const seen = new Set<string>();
  const enqueue = (f: ListedFile) => {
    if (seen.has(key(f))) return;
    seen.add(key(f));
    queue.push(f);
  };
  for (const file of referenced) {
    const listed = companyFileToListed(file, tenantId, ownerIds);
    if (listed) enqueue(listed);
    else report.files.notOurs += 1;
  }

  if (deps.storage) {
    const budget = { calls: 600, files: COMPANY_FILE_LIMIT };
    for (const bucket of ORPHAN_BUCKETS) {
      const listing = await listStorageFiles(deps.storage, bucket, budget, tenantId);
      listing.files.forEach(enqueue);
      report.files.notes.push(...listing.notes);
    }
  } else {
    report.files.notes.push("Supabase Storage isn't configured here: its files were not removed.");
  }
  if (deps.cloudinary) {
    const listing = await listCloudinaryFiles(
      deps.cloudinary,
      { calls: 40, files: COMPANY_FILE_LIMIT },
      `${CLOUDINARY_ROOT}${tenantId}/`,
    );
    listing.files.forEach(enqueue);
    report.files.notes.push(...listing.notes);
  } else {
    report.files.notes.push("Cloudinary isn't configured here: its files were not removed.");
  }

  if (queue.length > COMPANY_FILE_LIMIT) {
    report.files.notes.push(
      `${queue.length - COMPANY_FILE_LIMIT} more files were left for the weekly orphaned-file sweep.`,
    );
    queue.length = COMPANY_FILE_LIMIT;
  }
  const clients = { cloudinary: deps.cloudinary, storage: deps.storage };
  for (let i = 0; i < queue.length; i += PARALLEL) {
    const outcomes = await Promise.all(queue.slice(i, i + PARALLEL).map((f) => deleteOrphanFile(f, clients)));
    for (const outcome of outcomes) {
      if (outcome === "deleted") report.files.deleted += 1;
      else if (outcome === "not_found") report.files.alreadyGone += 1;
      else report.files.failed += 1;
    }
  }
  return report;
}

/** The real stores, on the server. */
export function companyDeleteDeps(): DeleteCompanyDeps {
  const admin = getSupabaseAdmin();
  return {
    db: getDb(),
    cloudinary: isCloudinaryConfigured() ? (cloudinary as unknown as CloudinaryAdmin) : null,
    storage: admin as StorageAdmin | null,
    deleteSignIn: admin
      ? async (authUserId) => {
          const { error } = await admin.auth.admin.deleteUser(authUserId);
          if (!error) return "deleted";
          return /not.?found/i.test(error.message) ? "not_found" : "failed";
        }
      : null,
  };
}
