import "server-only";
import { v2 as cloudinary } from "cloudinary";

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

export function getCloudinaryPublicConfig() {
  return {
    cloudName,
    apiKey,
    isConfigured: isCloudinaryConfigured(),
  };
}

export type CloudinaryFolder =
  | "vault-documents"
  | "profiles"
  | "branding"
  | "task-proofs"
  | "expenses"
  | "field-visits";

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

  const paramsToSign: Record<string, string | number> = {
    folder,
    timestamp,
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
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to sign upload request";
    return { ok: false, error: message };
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

/**
 * Delete an asset from Cloudinary when replaced or deleted.
 */
export async function deleteCloudinaryAsset(
  publicId: string,
  resourceType: "image" | "raw" | "video" = "image"
): Promise<boolean> {
  if (!isCloudinaryConfigured()) return false;
  try {
    const res = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      invalidate: true,
    });
    return res.result === "ok";
  } catch {
    return false;
  }
}
