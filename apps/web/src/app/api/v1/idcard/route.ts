import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { recordAuditEvent } from "@/lib/audit";
import { normaliseLayout } from "@/lib/idcard/layout";

export const dynamic = "force-dynamic";

const HEX = /^#[0-9a-fA-F]{6}$/;

function clampNumber(v: unknown, min: number, max: number): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
}

/**
 * The app's own card settings, kept beside the web's layout. Only known
 * keys of known types survive, so the column can't be stuffed with
 * anything else.
 */
function mobileCardSettings(body: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  if (typeof body.template === "string") out.template = body.template.slice(0, 40);
  const w = clampNumber(body.cardWidthMm, 20, 120);
  const h = clampNumber(body.cardHeightMm, 20, 120);
  if (w !== undefined) out.cardWidthMm = w;
  if (h !== undefined) out.cardHeightMm = h;

  if (body.printedFields && typeof body.printedFields === "object") {
    const fields: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(body.printedFields as Record<string, unknown>).slice(0, 20)) {
      if (/^[A-Za-z]{1,30}$/.test(k) && typeof v === "boolean") fields[k] = v;
    }
    out.printedFields = fields;
  }

  if (body.styling && typeof body.styling === "object") {
    const s = body.styling as Record<string, unknown>;
    const styling: Record<string, unknown> = {};
    if (typeof s.headerColor === "string" && HEX.test(s.headerColor)) styling.headerColor = s.headerColor;
    if (typeof s.accentColor === "string" && HEX.test(s.accentColor)) styling.accentColor = s.accentColor;
    if (typeof s.qrPosition === "string" && /^[A-Z_]{1,30}$/.test(s.qrPosition)) styling.qrPosition = s.qrPosition;
    const radius = clampNumber(s.borderRadius, 0, 48);
    if (radius !== undefined) styling.borderRadius = radius;
    out.styling = styling;
  }
  return out;
}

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
      where: { id: auth.session.tenant.id },
      include: {
        branches: { where: { isActive: true }, take: 1 },
      },
    });

    if (!tenant) {
      return NextResponse.json({ ok: false, error: "Tenant not found." }, { status: 404 });
    }

    const savedLayout = (tenant.idCardLayout as Record<string, unknown> | null) || {};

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
    console.error("[api/v1/idcard GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load the ID card settings. Try again." },
      { status: 500 }
    );
  }
}

/**
 * Same guard as the web's ID card designer (lib/idcard/actions.ts):
 * EMPLOYEES module + settings.manage. The web's layout is kept and
 * normalised; the app's settings are stored beside it.
 */
export async function PUT(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: "settings.manage" });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const raw = await req.json().catch(() => ({}));
    const body: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const db = auth.db;
    const session = auth.session;

    const current = await db.tenant.findUniqueOrThrow({
      where: { id: session.tenant.id },
      select: { idCardLayout: true },
    });
    const existing =
      current.idCardLayout && typeof current.idCardLayout === "object" && !Array.isArray(current.idCardLayout)
        ? (current.idCardLayout as Record<string, unknown>)
        : {};

    const mobile = mobileCardSettings(body);
    // Rebuilt from known keys only, so anything stored unchecked before is dropped.
    const stored = {
      ...normaliseLayout({ ...existing, ...body }),
      ...mobileCardSettings(existing),
      ...mobile,
    };

    await db.tenant.update({
      where: { id: session.tenant.id },
      data: {
        idCardLayout: stored as unknown as object,
      },
    });

    await recordAuditEvent(session, {
      action: "settings.id_card_saved",
      entityType: "tenant",
      entityId: session.tenant.id,
      after: { orientation: stored.orientation, background: "unchanged", via: "mobile" },
    });

    return NextResponse.json({
      ok: true,
      message: "ID Card layout and element styling saved to company settings.",
      config: mobile,
    });
  } catch (err: unknown) {
    console.error("[api/v1/idcard PUT]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't save the ID card settings. Try again." },
      { status: 500 }
    );
  }
}
