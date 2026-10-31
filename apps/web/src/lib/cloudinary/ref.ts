/**
 * Telling our own Cloudinary files apart from everything else. Pure — no
 * secret, no SDK — so the media path checks that browser code also imports
 * (lib/media/bucket.ts) can use it. Signing lives in ./server.ts.
 */

export const CLOUDINARY_FOLDERS = [
  "vault-documents",
  "profiles",
  "branding",
  "task-proofs",
  "expenses",
  "field-visits",
] as const;

export type CloudinaryFolder = (typeof CLOUDINARY_FOLDERS)[number];

export function isCloudinaryFolder(value: unknown): value is CloudinaryFolder {
  return typeof value === "string" && (CLOUDINARY_FOLDERS as readonly string[]).includes(value);
}

export interface CloudinaryRef {
  resourceType: "image" | "raw" | "video";
  deliveryType: "upload" | "authenticated" | "private";
  publicId: string;
  format: string;
}

function ourCloudName(): string {
  return (
    process.env.CLOUDINARY_CLOUD_NAME ||
    process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ||
    ""
  );
}

/**
 * A delivery URL from OUR Cloudinary account, taken apart. Anything else —
 * another host, another account, a lookalike — is null. Stored file links
 * are untrusted input (they come back from the browser or phone).
 */
export function parseOurCloudinaryUrl(url: string): CloudinaryRef | null {
  const cloudName = ourCloudName();
  if (!cloudName || typeof url !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "res.cloudinary.com") return null;

  // /<cloud>/<resource_type>/<type>/[s--sig--/][transformations/][v123/]<public_id>[.<ext>]
  let parts: string[];
  try {
    parts = parsed.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const [cloud, resourceType, deliveryType, ...rest] = parts;
  if (cloud !== cloudName) return null;
  if (resourceType !== "image" && resourceType !== "raw" && resourceType !== "video") return null;
  if (deliveryType !== "upload" && deliveryType !== "authenticated" && deliveryType !== "private") {
    return null;
  }
  // Every public id we sign starts with "flowhrms/".
  const start = rest.indexOf("flowhrms");
  if (start < 0) return null;
  const tail = rest.slice(start).join("/");
  if (tail.includes("..")) return null;

  // Raw files keep their extension in the public id; images and videos don't.
  const dot = tail.lastIndexOf(".");
  if (resourceType === "raw" || dot < tail.lastIndexOf("/")) {
    return { resourceType, deliveryType, publicId: tail, format: "" };
  }
  return {
    resourceType,
    deliveryType,
    publicId: tail.slice(0, dot),
    format: tail.slice(dot + 1),
  };
}

/**
 * Is this file filed under one record — a task, a person — of this company?
 *
 * New uploads (signed by our server): flowhrms/<tenantId>/<folder>/<ownerId>/…
 * Uploads from app builds before 26-10-2026, signed on the phone, carry no
 * company: flowhrms/<folder>/<ownerId>/… — accepted only because the caller
 * passes an `ownerId` it has ALREADY loaded from this company's records.
 */
export function cloudinaryRefForRecord(
  url: string,
  tenantId: string,
  folder: CloudinaryFolder,
  ownerId: string,
): boolean {
  const ref = parseOurCloudinaryUrl(url);
  if (!ref || !ownerId) return false;
  return (
    ref.publicId.startsWith(`flowhrms/${tenantId}/${folder}/${ownerId}/`) ||
    ref.publicId.startsWith(`flowhrms/${folder}/${ownerId}/`)
  );
}

/**
 * Why cloudinaryRefForRecord() refused a link, for the logs. Shows no more
 * of the link than its folder.
 */
export function explainCloudinaryRefMismatch(
  url: unknown,
  tenantId: string,
  folder: CloudinaryFolder,
  ownerId: string,
): string {
  if (typeof url !== "string" || !url) return "no link";
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return "not a link";
  }
  if (host !== "res.cloudinary.com") return `not Cloudinary (host ${host})`;
  const ref = parseOurCloudinaryUrl(url);
  if (!ref) return "not a file on our Cloudinary account (other cloud name, kind or path)";
  if (!ownerId) return "no record to file it under";
  if (cloudinaryRefForRecord(url, tenantId, folder, ownerId)) return "ok";
  const filedUnder = ref.publicId.split("/").slice(0, -1).join("/");
  return `filed under ${filedUnder}/, expected flowhrms/${tenantId}/${folder}/${ownerId}/`;
}

/** Is this a file in this company's own folder (and category) on our account? */
export function cloudinaryRefInTenant(
  url: string,
  tenantId: string,
  folder?: CloudinaryFolder,
): boolean {
  const ref = parseOurCloudinaryUrl(url);
  if (!ref) return false;
  const prefix = folder ? `flowhrms/${tenantId}/${folder}/` : `flowhrms/${tenantId}/`;
  return ref.publicId.startsWith(prefix);
}
