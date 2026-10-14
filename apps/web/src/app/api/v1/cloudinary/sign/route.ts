import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  generateUploadSignature,
  isCloudinaryConfigured,
  getCloudinaryPublicConfig,
  type CloudinaryFolder,
} from "@/lib/cloudinary/server";

export const dynamic = "force-dynamic";

function isUuid(val?: string | null): boolean {
  return Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));
}

async function resolveMembership(req: NextRequest) {
  const db = getDb();
  const headerEmail = req.headers.get("x-user-email");
  const headerUserId = req.headers.get("x-user-id");
  const headerTenantId = req.headers.get("x-tenant-id");

  // 1. Look up by user email
  if (headerEmail) {
    const user = await db.user.findFirst({
      where: { email: { equals: headerEmail, mode: "insensitive" } },
      include: {
        memberships: {
          include: { tenant: true, user: true, role: true },
        },
      },
    }).catch(() => null);

    if (user && user.memberships.length > 0) {
      if (headerTenantId) {
        const matching = user.memberships.find((m) => m.tenantId === headerTenantId);
        if (matching) return matching;
      }
      return user.memberships[0];
    }
  }

  // 2. Look up by user ID
  if (isUuid(headerUserId)) {
    const user = await db.user.findUnique({
      where: { id: headerUserId! },
      include: {
        memberships: {
          include: { tenant: true, user: true, role: true },
        },
      },
    }).catch(() => null);

    if (user && user.memberships.length > 0) {
      if (headerTenantId) {
        const matching = user.memberships.find((m) => m.tenantId === headerTenantId);
        if (matching) return matching;
      }
      return user.memberships[0];
    }
  }

  // 3. Fallback to active tenant membership
  const fallbackTenantId = isUuid(headerTenantId)
    ? headerTenantId!
    : "19cc363d-f16f-4f4d-a6ea-102e336e24d9";

  const fallback = await db.tenantMembership.findFirst({
    where: { tenantId: fallbackTenantId, status: "ACTIVE" },
    include: { tenant: true, user: true, role: true },
  }).catch(() => null);

  return fallback;
}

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
    const membership = await resolveMembership(req);
    if (!membership) {
      return NextResponse.json(
        { ok: false, error: "Authenticated membership required to request upload signature." },
        { status: 401 }
      );
    }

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
