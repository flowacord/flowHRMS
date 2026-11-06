import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { deleteCloudinaryAsset, type CloudinaryDeleteResult } from "@/lib/cloudinary/server";

/**
 * Delete a stored file, wherever it lives: our Cloudinary account (a stored
 * https link) or a private Supabase Storage bucket (a stored path).
 *
 * Callers MUST have checked first that the stored path belongs to the
 * record being removed (lib/storage/paths.ts, cloudinaryRefForRecord): this
 * uses the service role / API secret and deletes whatever it is given.
 *
 * "not_found" counts as done: the file is gone either way.
 */
export type RemoveResult = CloudinaryDeleteResult;

export async function removeStoredFile(path: string, bucket: string): Promise<RemoveResult> {
  if (path.startsWith("https://") || path.startsWith("http://")) {
    return deleteCloudinaryAsset(path);
  }
  const admin = getSupabaseAdmin();
  if (!admin) return "unconfigured";
  try {
    const { data, error } = await admin.storage.from(bucket).remove([path]);
    if (error) return "failed";
    return data && data.length > 0 ? "deleted" : "not_found";
  } catch {
    return "failed";
  }
}
