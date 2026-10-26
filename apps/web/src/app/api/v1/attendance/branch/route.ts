import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent } from "@/lib/audit";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/v1/attendance/branch
 * Updates an office location and its permitted area, with the web's rules
 * (lib/branches/actions.ts saveBranchAction): Attendance module plus
 * settings.manage, the branch must be this company's, coordinates come as
 * a pair, radius 50–5000 m.
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "ATTENDANCE", requiredPermission: "settings.manage" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;

    const body = await req.json().catch(() => ({}));
    const { branchId, name, address, lat, lng, radiusM } = body;

    if (!isUuid(branchId)) {
      return NextResponse.json(
        { ok: false, error: "A valid branchId is required." },
        { status: 400 }
      );
    }

    // Verify the branch belongs to the caller's tenant
    const existingBranch = await db.branch.findFirst({
      where: { id: branchId, tenantId: session.tenant.id },
    });

    if (!existingBranch) {
      return NextResponse.json(
        { ok: false, error: "That location is no longer available." },
        { status: 404 }
      );
    }

    // Coordinates validation
    if (lat != null && (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90)) {
      return NextResponse.json(
        { ok: false, error: "Latitude must be a valid number between -90 and 90." },
        { status: 400 }
      );
    }
    if (lng != null && (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180)) {
      return NextResponse.json(
        { ok: false, error: "Longitude must be a valid number between -180 and 180." },
        { status: 400 }
      );
    }
    // A coordinate without its partner cannot be checked against.
    if ((lat == null) !== (lng == null)) {
      return NextResponse.json(
        { ok: false, error: "Give both latitude and longitude, or leave both blank." },
        { status: 400 }
      );
    }
    if (radiusM != null && (!Number.isInteger(radiusM) || radiusM < 50 || radiusM > 5000)) {
      return NextResponse.json(
        { ok: false, error: "The permitted area must be between 50 and 5000 metres." },
        { status: 400 }
      );
    }
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (cleanName.length > 120) {
      return NextResponse.json({ ok: false, error: "Keep the name under 120 characters." }, { status: 400 });
    }
    const cleanAddress = typeof address === "string" ? address.trim() : undefined;
    if (cleanAddress && cleanAddress.length > 300) {
      return NextResponse.json({ ok: false, error: "Keep the address under 300 characters." }, { status: 400 });
    }

    const data = {
      name: cleanName || existingBranch.name,
      address: cleanAddress !== undefined ? cleanAddress || null : existingBranch.address,
      lat: typeof lat === "number" ? lat : existingBranch.lat,
      lng: typeof lng === "number" ? lng : existingBranch.lng,
      radiusM: typeof radiusM === "number" ? radiusM : existingBranch.radiusM,
    };

    const updated = await db.branch.update({
      where: { id: existingBranch.id },
      data,
    });

    await recordAuditEvent(session, {
      action: "settings.branch_updated",
      entityType: "branch",
      entityId: updated.id,
      before: {
        name: existingBranch.name,
        lat: existingBranch.lat,
        lng: existingBranch.lng,
        radiusM: existingBranch.radiusM,
        isActive: existingBranch.isActive,
      },
      after: data,
    });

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
    console.error("[API_V1_ATTENDANCE_BRANCH]", err);
    return NextResponse.json(
      { ok: false, error: "The location could not be saved. Try again." },
      { status: 500 }
    );
  }
}
