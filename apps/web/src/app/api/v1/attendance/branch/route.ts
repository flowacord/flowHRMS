import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";

const isUuid = (val?: string | null) =>
  Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

/**
 * Helper to securely resolve caller membership and check strict role permissions
 */
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/**
 * PATCH /api/v1/attendance/branch
 * Strictly protected route: updates office branch physical location & geofence.
 * Only 'admin' or 'owner' roles can invoke this.
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { requiredRole: ["OWNER", "ADMIN", "SUPER_ADMIN"] });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const caller = auth.membership;

    const body = await req.json().catch(() => ({}));
    const { branchId, name, address, lat, lng, radiusM } = body;

    if (!branchId || !isUuid(branchId)) {
      return NextResponse.json(
        { ok: false, error: "A valid branchId is required." },
        { status: 400 }
      );
    }

    // Verify the branch belongs to the caller's tenant
    const existingBranch = await db.branch.findFirst({
      where: { id: branchId, tenantId: caller.tenantId },
    });

    if (!existingBranch) {
      return NextResponse.json(
        { ok: false, error: "Office location not found for this tenant." },
        { status: 404 }
      );
    }

    // Coordinates validation
    if (lat != null && (typeof lat !== "number" || lat < -90 || lat > 90)) {
      return NextResponse.json(
        { ok: false, error: "Latitude must be a valid number between -90 and 90." },
        { status: 400 }
      );
    }
    if (lng != null && (typeof lng !== "number" || lng < -180 || lng > 180)) {
      return NextResponse.json(
        { ok: false, error: "Longitude must be a valid number between -180 and 180." },
        { status: 400 }
      );
    }

    const radiusNumber =
      typeof radiusM === "number"
        ? Math.max(50, Math.min(5000, radiusM))
        : existingBranch.radiusM || 300;

    const previousCoords = {
      lat: existingBranch.lat,
      lng: existingBranch.lng,
      radiusM: existingBranch.radiusM,
      address: existingBranch.address,
    };

    // Update branch
    const updated = await db.branch.update({
      where: { id: branchId },
      data: {
        name: typeof name === "string" && name.trim() ? name.trim() : existingBranch.name,
        address: typeof address === "string" ? address.trim() : existingBranch.address,
        lat: typeof lat === "number" ? lat : existingBranch.lat,
        lng: typeof lng === "number" ? lng : existingBranch.lng,
        radiusM: radiusNumber,
      },
    });

    // Record security audit trail
    if (caller.user?.id) {
      await db.auditEvent.create({
        data: {
          tenantId: caller.tenantId,
          actorUserId: caller.user.id,
          actorType: "USER",
          action: "branch.geofence_updated",
          entityType: "Branch",
          entityId: branchId,
          reason: "Updated via mobile app admin location settings",
          before: previousCoords,
          after: {
            lat: updated.lat,
            lng: updated.lng,
            radiusM: updated.radiusM,
            address: updated.address,
          },
          metadata: {
            branchName: updated.name,
          },
        },
      }).catch(() => null);
    }

    return NextResponse.json({
      ok: true,
      message: `Office location updated successfully.`,
      branch: {
        id: updated.id,
        name: updated.name,
        address: updated.address,
        lat: updated.lat,
        lng: updated.lng,
        radiusM: updated.radiusM,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to update office location";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
