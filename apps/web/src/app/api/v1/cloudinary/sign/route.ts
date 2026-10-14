import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  generateUploadSignature,
  isCloudinaryConfigured,
  getCloudinaryPublicConfig,
  type CloudinaryFolder,
} from "@/lib/cloudinary/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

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
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);
    const membership = auth.membership;

    if (!isCloudinaryConfigured()) {
      return NextResponse.json(
        {
          ok: false,
          configured: false,
          error: "Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) are not configured in environment.",
        },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const folderCategory: CloudinaryFolder = body.folderCategory || "vault-documents";
    const subFolder: string = body.subFolder || membership.id;
    const resourceType: "image" | "raw" | "auto" = body.resourceType || "auto";

    const signatureData = generateUploadSignature({
      tenantId: membership.tenantId,
      folderCategory,
      subFolder,
      resourceType,
    });

    if (!signatureData.ok) {
      return NextResponse.json(
        { ok: false, error: signatureData.error || "Failed to generate signature" },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      data: {
        signature: signatureData.signature,
        timestamp: signatureData.timestamp,
        apiKey: signatureData.apiKey,
        cloudName: signatureData.cloudName,
        folder: signatureData.folder,
        resourceType,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to sign upload";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
