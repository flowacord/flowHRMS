import "server-only";
import { randomBytes } from "node:crypto";

/**
 * One line per step of a file upload, so a failure can be followed in the
 * host's log viewer:
 *
 *   [upload] sign:ok {"uploadId":"3f9a1c2e","category":"task-proofs",...}
 *
 * The sign route makes an `uploadId` and the app sends it back with its
 * report of what Cloudinary said (/api/v1/cloudinary/report), so those
 * lines share it. The route that saves the link logs the file's public id,
 * which the report's success line also carries. Search the logs for
 * "[upload]" to see every upload, or for an id to follow one.
 *
 * Never logged: the API secret, the signature, the person's email, or the
 * file itself. The API key only as its last 4 characters, which is enough
 * to see which key the server is using.
 */

export function newUploadId(): string {
  return randomBytes(4).toString("hex");
}

/** "…a1b2": which key, without the key. */
export function keyHint(key: string | undefined | null): string {
  return key ? `…${key.slice(-4)}` : "(none)";
}

export function uploadLog(
  level: "info" | "warn" | "error",
  stage: string,
  fields: Record<string, unknown> = {},
): void {
  let detail: string;
  try {
    detail = JSON.stringify(fields);
  } catch {
    detail = "{}";
  }
  const line = `[upload] ${stage} ${detail}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
