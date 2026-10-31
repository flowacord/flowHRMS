import { NextRequest, NextResponse } from "next/server";
import {
  checkCloudinaryCredentialsOnce,
  cloudinaryConfigSummary,
  generateUploadSignature,
  isCloudinaryConfigured,
  isCloudinaryFolder,
  getCloudinaryPublicConfig,
} from "@/lib/cloudinary/server";
import { newUploadId, uploadLog } from "@/lib/cloudinary/log";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/cloudinary/sign
 * Check if Cloudinary is configured and get public cloudName/apiKey
 */
export async function GET() {
  const config = getCloudinaryPublicConfig();
  return NextResponse.json({
    ok: true,
    configured: config.isConfigured,
    cloudName: config.cloudName,
    apiKey: config.apiKey,
  });
}

/**
 * POST /api/v1/cloudinary/sign
 * Generate signed upload parameters for direct client-to-Cloudinary upload
 *
 * Each outcome is one "[upload] sign:…" line in the server log
 * (lib/cloudinary/log.ts), with the uploadId the app reports back with.
 */
export async function POST(req: NextRequest) {
  const uploadId = newUploadId();
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      uploadLog("warn", "sign:refused", {
        uploadId,
        why: "not signed in",
        status: auth.status,
        code: auth.code,
        bearer: /^Bearer\s+\S/i.test(req.headers.get("authorization") ?? ""),
      });
      return apiAuthError(auth);
    }
    const membership = auth.membership;
    const who = { uploadId, company: membership.tenantId, member: membership.id };

    if (!isCloudinaryConfigured()) {
      uploadLog("error", "sign:not-configured", { ...who, ...cloudinaryConfigSummary() });
      return NextResponse.json(
        {
          ok: false,
          configured: false,
          error: "Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) are not configured in environment.",
        },
        { status: 503 }
      );
    }
    checkCloudinaryCredentialsOnce();

    const body = await req.json().catch(() => ({}));
    const folderCategory = body.folderCategory ?? "vault-documents";
    if (!isCloudinaryFolder(folderCategory)) {
      uploadLog("warn", "sign:refused", {
        ...who,
        why: "unknown folder",
        folderCategory: String(folderCategory).slice(0, 40),
      });
      return NextResponse.json({ ok: false, error: "Unknown upload folder." }, { status: 400 });
    }
    // The server picks the folder, so a file can only be filed under the
    // caller (or a task they're doing) in their own company — and a link
    // can't later be claimed for someone else's record.
    let subFolder: string = membership.id;
    if (folderCategory === "task-proofs") {
      const task =
        isUuid(body.subFolder)
          ? await auth.db.task.findFirst({
              where: { id: body.subFolder, tenantId: membership.tenantId, assigneeId: membership.id },
              select: { id: true },
            })
          : null;
      if (!task) {
        uploadLog("warn", "sign:refused", {
          ...who,
          folderCategory,
          why: isUuid(body.subFolder)
            ? "task not in this company or not assigned to this person"
            : "no task id sent",
          task: isUuid(body.subFolder) ? body.subFolder : null,
        });
        return NextResponse.json({ ok: false, error: "That task isn't yours." }, { status: 403 });
      }
      subFolder = task.id;
    } else if (folderCategory === "branding") {
      if (!auth.isOwner && !auth.session.permissions.has("settings.manage")) {
        uploadLog("warn", "sign:refused", { ...who, folderCategory, why: "no settings.manage permission" });
        return NextResponse.json(
          { ok: false, error: "You don't have permission to do this." },
          { status: 403 }
        );
      }
      subFolder = "company";
    }
    const resourceType: "image" | "raw" | "auto" =
      body.resourceType === "image" || body.resourceType === "raw" ? body.resourceType : "auto";

    const signatureData = generateUploadSignature({
      tenantId: membership.tenantId,
      folderCategory,
      subFolder,
      resourceType,
    });

    if (!signatureData.ok) {
      uploadLog("error", "sign:failed", { ...who, folderCategory, reason: signatureData.error });
      return NextResponse.json(
        { ok: false, error: signatureData.error || "Upload couldn't be prepared. Try again." },
        { status: 500 }
      );
    }

    const config = cloudinaryConfigSummary();
    uploadLog("info", "sign:ok", {
      ...who,
      folderCategory,
      resourceType,
      folder: signatureData.folder,
      type: signatureData.type,
      timestamp: signatureData.timestamp,
      cloudName: config.cloudName,
      key: config.key,
      keyFrom: config.keyFrom,
    });

    return NextResponse.json({
      ok: true,
      data: {
        signature: signatureData.signature,
        timestamp: signatureData.timestamp,
        apiKey: signatureData.apiKey,
        cloudName: signatureData.cloudName,
        folder: signatureData.folder,
        // The client must send this with the upload: it is part of the signature.
        type: signatureData.type,
        resourceType,
        // Sent back with the app's report of the upload, to join the log lines.
        uploadId,
      },
    });
  } catch (err: unknown) {
    uploadLog("error", "sign:exception", {
      uploadId,
      reason: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ ok: false, error: "Upload couldn't be prepared. Try again." }, { status: 500 });
  }
}
