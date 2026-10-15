import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * Mobile & Web ID Card Studio API (GET & PUT /api/v1/idcard)
 * Scoped strictly to the active tenant workspace.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const membership = auth.membership;
    const tenant = await db.tenant.findUnique({
      where: { id: membership.tenantId },
      include: {
        branches: { where: { isActive: true }, take: 1 },
      },
    });

    if (!tenant) {
      return NextResponse.json({ ok: false, error: "Tenant not found." }, { status: 404 });
    }

    const savedLayout = (tenant.idCardLayout as any) || {};

    return NextResponse.json({
      ok: true,
      data: {
        template: savedLayout.template || "STANDARD_PORTRAIT",
        cardWidthMm: savedLayout.cardWidthMm || 54,
        cardHeightMm: savedLayout.cardHeightMm || 86,
        printedFields: savedLayout.printedFields || {
          photo: true,
          qrCode: true,
          bloodGroup: true,
          emergencyContact: true,
          joinDate: true,
          barcode: false,
        },
        styling: savedLayout.styling || {
          headerColor: "#1E1B4B",
          accentColor: "#6366F1",
          qrPosition: "BOTTOM_CENTER",
          borderRadius: 16,
        },
        previewMember: {
          name: auth.user.displayName || "Employee",
          code: membership.employeeCode || "EMP-001",
          role: membership.role?.name || "Staff",
          department: "Operations",
          bloodGroup: membership.bloodGroup || "O+ Pos",
          emergencyContact: "+91 98765 43210",
          validThru: "10/2028",
          companyName: tenant.name,
        },
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load ID card configuration";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const isPrivileged =
      auth.isOwner ||
      auth.membership.permissions.has("settings.manage") ||
      ["ADMIN", "SUPER_ADMIN"].includes(auth.role.key);

    if (!isPrivileged) {
      return NextResponse.json(
        { ok: false, error: "Access denied. Only company administrators can edit ID card styling." },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const db = auth.db;

    await db.tenant.update({
      where: { id: auth.membership.tenantId },
      data: {
        idCardLayout: body,
      },
    });

    return NextResponse.json({
      ok: true,
      message: "ID Card layout and element styling saved to company settings.",
      config: body,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to update ID card settings";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
