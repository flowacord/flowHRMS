import { cloudinaryRefForRecord } from "@/lib/cloudinary/ref";
import { mediaPathOk } from "@/lib/media/bucket";
import { documentPathOk, proofPathOk, receiptPathOk } from "@/lib/storage/paths";
import type { StoredFile } from "./deletion-plan";

/**
 * Is this stored file really filed under the record it hangs off — in this
 * company, under this person or task? The same rules the app uses before it
 * serves a file. A file that fails is never deleted as part of an account
 * deletion: a stored link is untrusted input (it came from a phone), and it
 * could point at someone else's file, or at nothing of ours at all.
 *
 * `ownerId`: the membership id, or the task id for task proof.
 */
export function fileBelongs(
  file: Pick<StoredFile, "kind" | "path">,
  tenantId: string,
  ownerId: string,
): boolean {
  const remote = file.path.startsWith("https://") || file.path.startsWith("http://");
  switch (file.kind) {
    case "profile photo":
      return remote
        ? cloudinaryRefForRecord(file.path, tenantId, "profiles", ownerId)
        : mediaPathOk(file.path, tenantId, "photos");
    case "document":
      return remote
        ? cloudinaryRefForRecord(file.path, tenantId, "vault-documents", ownerId)
        : documentPathOk(file.path, tenantId, ownerId);
    case "receipt":
      return remote
        ? cloudinaryRefForRecord(file.path, tenantId, "expenses", ownerId)
        : receiptPathOk(file.path, tenantId, ownerId);
    case "task proof":
      return remote
        ? cloudinaryRefForRecord(file.path, tenantId, "task-proofs", ownerId)
        : proofPathOk(file.path, tenantId, ownerId);
    case "visit photo":
      return remote
        ? cloudinaryRefForRecord(file.path, tenantId, "field-visits", ownerId)
        : mediaPathOk(file.path, tenantId, "visits");
  }
}
