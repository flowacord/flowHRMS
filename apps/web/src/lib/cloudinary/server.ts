import "server-only";
import { v2 as cloudinary } from "cloudinary";
import { parseOurCloudinaryUrl, type CloudinaryFolder } from "./ref";
import { keyHint, uploadLog } from "./log";

/**
 * FlowHRMS Cloudinary Integration
 *
 * Configures Cloudinary for secure enterprise media and document storage.
 * Supports:
 *  - Employee profile avatars & ID card photos
 *  - Company branding (logos, splash animations, ID card layouts)
 *  - Employee document vault (encrypted storage, auto-compressed PDFs/scans)
 *  - Task completion proofs & field visit check-in photos
 *  - Expense receipts
 */

const cloudName =
  process.env.CLOUDINARY_CLOUD_NAME ||
  process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ||
  "";
const apiKey =
  process.env.CLOUDINARY_API_KEY ||
  process.env.NEXT_PUBLIC_CLOUDINARY_API_KEY ||
  "";
const apiSecret = process.env.CLOUDINARY_API_SECRET || "";

// Configure singleton instance if credentials exist
if (cloudName && apiKey && apiSecret) {
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });
}

export function isCloudinaryConfigured(): boolean {
  return Boolean(cloudName && apiKey && apiSecret);
}

/**
 * Which settings the server is using, by name only, for the logs. A key
 * taken from NEXT_PUBLIC_CLOUDINARY_API_KEY next to a newer secret is the
 * usual cause of "Invalid Signature".
 */
export function cloudinaryConfigSummary() {
  return {
    cloudName: cloudName || "(none)",
    cloudNameFrom: process.env.CLOUDINARY_CLOUD_NAME
      ? "CLOUDINARY_CLOUD_NAME"
      : process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME
        ? "NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME"
        : "(missing)",
    key: keyHint(apiKey),
    keyFrom: process.env.CLOUDINARY_API_KEY
      ? "CLOUDINARY_API_KEY"
      : process.env.NEXT_PUBLIC_CLOUDINARY_API_KEY
        ? "NEXT_PUBLIC_CLOUDINARY_API_KEY"
        : "(missing)",
    secret: apiSecret ? "set" : "(missing)",
  };
}

let credentialCheck: Promise<void> | null = null;

/**
 * Once per server start, ask Cloudinary whether the key and secret belong
 * together, and log the answer. Does not hold up the upload that triggers
 * it. A "failed" line here means every upload will get "Invalid Signature"
 * until the two settings on the host are a matching pair.
 */
export function checkCloudinaryCredentialsOnce(): void {
  if (credentialCheck || !isCloudinaryConfigured()) return;
  credentialCheck = cloudinary.api
    .ping()
    .then(() => uploadLog("info", "credentials:ok", cloudinaryConfigSummary()))
    .catch((err: unknown) => {
      const e = err as { error?: { message?: string; http_code?: number }; message?: string };
      uploadLog("error", "credentials:failed", {
        ...cloudinaryConfigSummary(),
        httpCode: e?.error?.http_code ?? null,
        reason: e?.error?.message ?? e?.message ?? String(err),
        hint: "The API key and secret on the host are not a matching pair, or the cloud name is wrong.",
      });
    });
}

export function getCloudinaryPublicConfig() {
  return {
    cloudName,
    apiKey,
    isConfigured: isCloudinaryConfigured(),
  };
}

export {
  CLOUDINARY_FOLDERS,
  explainCloudinaryRefMismatch,
  isCloudinaryFolder,
  parseOurCloudinaryUrl,
  cloudinaryRefInTenant,
  cloudinaryRefForRecord,
  type CloudinaryFolder,
  type CloudinaryRef,
} from "./ref";

/**
 * Files are uploaded as "authenticated": Cloudinary serves them only through
 * a link our server signs, never from a guessable public URL. Older uploads
 * made before this ("upload" type) are still public until moved in Cloudinary.
 */
const DELIVERY_TYPE = "authenticated";

/**
 * A link that works for `ttlSeconds`, for a file the caller has ALREADY been
 * checked for. Null for anything that isn't on our account.
 */
export function cloudinaryDeliveryUrl(url: string, ttlSeconds: number): string | null {
  const ref = parseOurCloudinaryUrl(url);
  if (!ref || !isCloudinaryConfigured()) return null;
  // A legacy public upload: already public, nothing to sign.
  if (ref.deliveryType === "upload") return url;
  try {
    return cloudinary.utils.private_download_url(ref.publicId, ref.format, {
      resource_type: ref.resourceType,
      type: ref.deliveryType,
      expires_at: Math.floor(Date.now() / 1000) + ttlSeconds,
    });
  } catch (err: unknown) {
    uploadLog("error", "view-link:failed", {
      publicId: ref.publicId,
      reason: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export interface SignatureRequest {
  tenantId: string;
  folderCategory: CloudinaryFolder;
  subFolder?: string; // e.g. membershipId or taskId
  resourceType?: "image" | "raw" | "auto";
}

export interface SignatureResponse {
  ok: boolean;
  signature?: string;
  timestamp?: number;
  apiKey?: string;
  cloudName?: string;
  folder?: string;
  /** Delivery type the client must send with the upload (it is signed). */
  type?: string;
  error?: string;
}

/**
 * Generate a cryptographically signed upload signature for direct
 * client-to-Cloudinary upload from browser or mobile app.
 */
export function generateUploadSignature(
  req: SignatureRequest
): SignatureResponse {
  if (!isCloudinaryConfigured()) {
    return {
      ok: false,
      error: "Cloudinary is not fully configured on the server (missing environment variables).",
    };
  }

  const timestamp = Math.round(new Date().getTime() / 1000);
  const cleanTenant = req.tenantId.replace(/[^a-zA-Z0-9-_]/g, "");
  const cleanSub = req.subFolder ? req.subFolder.replace(/[^a-zA-Z0-9-_]/g, "") : "";

  const folder = cleanSub
    ? `flowhrms/${cleanTenant}/${req.folderCategory}/${cleanSub}`
    : `flowhrms/${cleanTenant}/${req.folderCategory}`;

  // `type` is signed too, so the client can't turn it back into a public upload.
  const paramsToSign: Record<string, string | number> = {
    folder,
    timestamp,
    type: DELIVERY_TYPE,
  };

  try {
    const signature = cloudinary.utils.api_sign_request(paramsToSign, apiSecret);
    return {
      ok: true,
      signature,
      timestamp,
      apiKey,
      cloudName,
      folder,
      type: DELIVERY_TYPE,
    };
  } catch (err: unknown) {
    uploadLog("error", "sign:exception", {
      folder,
      reason: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, error: "Upload couldn't be prepared. Try again." };
  }
}

/**
 * Generate optimized Cloudinary Delivery URLs with auto-format and responsive sizing.
 */
export function getOptimizedMediaUrl(
  pathOrPublicId: string | null | undefined,
  options?: {
    width?: number;
    height?: number;
    crop?: "fill" | "thumb" | "fit" | "scale" | "limit";
    gravity?: "face" | "center" | "auto";
    quality?: "auto" | number;
    format?: "auto" | "webp" | "jpg" | "png";
  }
): string | null {
  if (!pathOrPublicId) return null;

  // If it's already a full HTTP(S) URL
  if (pathOrPublicId.startsWith("http://") || pathOrPublicId.startsWith("https://")) {
    return pathOrPublicId;
  }

  if (!isCloudinaryConfigured()) {
    return pathOrPublicId;
  }

  try {
    return cloudinary.url(pathOrPublicId, {
      secure: true,
      fetch_format: options?.format || "auto",
      quality: options?.quality || "auto",
      width: options?.width,
      height: options?.height,
      crop: options?.crop || (options?.width && options?.height ? "fill" : undefined),
      gravity: options?.gravity || (options?.crop === "thumb" ? "face" : undefined),
    });
  } catch {
    return pathOrPublicId;
  }
}

export type CloudinaryDeleteResult = "deleted" | "not_found" | "failed" | "unconfigured";

/**
 * Delete one of our Cloudinary files, given its stored link.
 *
 * The delivery type must be the file's own: files are uploaded as
 * "authenticated" (DELIVERY_TYPE), and Cloudinary's destroy defaults to
 * "upload" — asked that way it answers "not found" and the file stays.
 * Callers MUST have checked the link belongs to the record being removed
 * (cloudinaryRefForRecord) — this deletes whatever it is given.
 */
export async function deleteCloudinaryAsset(url: string): Promise<CloudinaryDeleteResult> {
  if (!isCloudinaryConfigured()) return "unconfigured";
  const ref = parseOurCloudinaryUrl(url);
  if (!ref) return "failed";
  try {
    const res = await cloudinary.uploader.destroy(ref.publicId, {
      resource_type: ref.resourceType,
      type: ref.deliveryType,
      invalidate: true,
    });
    if (res.result === "ok") return "deleted";
    if (res.result === "not found") return "not_found";
    return "failed";
  } catch {
    return "failed";
  }
}
