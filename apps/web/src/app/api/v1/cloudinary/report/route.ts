import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { uploadLog } from "@/lib/cloudinary/log";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";

export const dynamic = "force-dynamic";

const short = (max: number) =>
  z
    .string()
    .transform((s) => s.slice(0, max))
    .optional();

/** What the app saw when it uploaded a file to Cloudinary itself. */
const reportSchema = z.object({
  uploadId: short(16),
  outcome: z.enum(["ok", "failed"]),
  /** Where it ended: asking us to sign, the upload itself, or the app. */
  stage: z.enum(["sign", "upload-json", "upload-stream", "upload-web", "exception"]),
  folderCategory: short(40),
  resourceType: short(10),
  mimeType: short(60),
  sizeBytes: z.number().int().nonnegative().optional(),
  httpStatus: z.number().int().optional(),
  /** Cloudinary's own error message ("Invalid Signature …", "Stale request …"). */
  message: short(500),
  publicId: short(300),
  durationMs: z.number().int().nonnegative().optional(),
  platform: short(20),
  appVersion: short(30),
});

/** What Cloudinary's usual refusals mean for us, in the log line. */
function hintFor(message: string | undefined): string | null {
  if (!message) return null;
  if (/invalid signature/i.test(message)) {
    return "The API key and secret on the host are not a matching pair (see the [upload] credentials: line).";
  }
  if (/stale request/i.test(message)) {
    return "The upload reached Cloudinary over an hour after it was signed (phone offline, or its clock is wrong).";
  }
  if (/api_key|unknown api key/i.test(message)) {
    return "Cloudinary doesn't know this API key: check CLOUDINARY_API_KEY and the cloud name on the host.";
  }
  if (/file size too large|too large/i.test(message)) {
    return "The file is over the Cloudinary plan's size limit.";
  }
  return null;
}

/**
 * POST /api/v1/cloudinary/report
 *
 * The app uploads straight to Cloudinary, so the server never sees
 * Cloudinary's answer. The app reports it here and it is written to the
 * server log as "[upload] app:ok" or "[upload] app:failed", next to the
 * "[upload] sign:…" line with the same uploadId (lib/cloudinary/log.ts).
 * Nothing is stored.
 */
export async function POST(req: NextRequest) {
  const auth = await resolveApiAuth(req);
  if (!auth.ok) return apiAuthError(auth);

  const limit = await checkRateLimit(req, {
    action: "cloudinary:report",
    identifier: auth.membership.id,
    maxRequests: 60,
    windowSeconds: 10 * 60,
  });
  if (!limit.allowed) return rateLimitResponse(limit);

  const parsed = reportSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Bad report." }, { status: 400 });
  }
  const r = parsed.data;
  uploadLog(r.outcome === "ok" ? "info" : "error", `app:${r.outcome}`, {
    uploadId: r.uploadId ?? null,
    company: auth.membership.tenantId,
    member: auth.membership.id,
    stage: r.stage,
    folderCategory: r.folderCategory,
    resourceType: r.resourceType,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    httpStatus: r.httpStatus,
    message: r.message,
    publicId: r.publicId,
    durationMs: r.durationMs,
    platform: r.platform,
    appVersion: r.appVersion,
    ...(hintFor(r.message) ? { hint: hintFor(r.message) } : {}),
  });
  return NextResponse.json({ ok: true });
}
