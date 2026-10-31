import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent } from "@/lib/audit";
import { branchUpdateSchema, fieldErrors } from "@flowhrms/validation";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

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
    // The web's location rules (@flowhrms/validation branchUpdateSchema):
    // coordinates in range and as a pair, radius 50–5000 m, name and
    // address within their limits.
    const parsed = branchUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Check the location details.",
          fieldErrors: fieldErrors(parsed.error),
        },
        { status: 400 }
      );
    }
    const { branchId, name, address, lat, lng, radiusM } = parsed.data;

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

    const data = {
      name: name || existingBranch.name,
      address: address !== undefined ? address || null : existingBranch.address,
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
