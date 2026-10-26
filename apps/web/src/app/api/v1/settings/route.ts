import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent } from "@/lib/audit";
import { canManageBilling } from "@/lib/billing/policy";
import { isGstin } from "@/lib/billing/pricing";
import { mediaPathOk } from "@/lib/media/bucket";
import { mediaUrl } from "@/lib/media/urls";
import { TIMEZONES } from "@/lib/settings/constants";

export const dynamic = "force-dynamic";

/**
 * Mobile & Web Company Settings API (GET & PUT /api/v1/settings)
 * Directly wired to the live PostgreSQL `Tenant` table.
 */
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/** Every member reads the brand (the app shows the company name); invoice details only billing managers. */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const billing = canManageBilling(session);

    const tenant = await db.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        slug: true,
        name: true,
        status: true,
        timezone: true,
        logoPath: true,
        splashPath: true,
        splashMime: true,
        splashEnabled: true,
        industry: true,
        staffCount: true,
        addressPincode: true,
        addressCity: true,
        addressState: true,
        addressCountry: true,
        billingName: true,
        billingGstin: true,
        billingAddress: true,
        billingCity: true,
        billingState: true,
        billingPincode: true,
        plan: true,
        trialEndsAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!tenant) {
      return NextResponse.json(
        { ok: false, error: "Tenant not found." },
        { status: 404 }
      );
    }

    // Live counts from the database
    const [peopleCount, locationCount, deptCount] = await Promise.all([
      db.tenantMembership.count({ where: { tenantId, status: "ACTIVE" } }),
      db.branch.count({ where: { tenantId, isActive: true } }),
      db.department.count({ where: { tenantId, isActive: true } }),
    ]);

    // The logo is private: only a short-lived link, never the stored path.
    const logoUrl =
      tenant.logoPath && mediaPathOk(tenant.logoPath, tenantId, "logo")
        ? await mediaUrl(tenant.logoPath)
        : null;

    return NextResponse.json({
      ok: true,
      data: {
        tenantId: tenant.id,
        slug: tenant.slug,
        brandName: tenant.name,
        legalName: billing ? tenant.billingName || tenant.name : tenant.name,
        gstin: billing ? tenant.billingGstin || "" : "",
        address: billing ? tenant.billingAddress || "" : "",
        city: tenant.billingCity || tenant.addressCity || "",
        state: tenant.billingState || tenant.addressState || "",
        pincode: billing ? tenant.billingPincode || tenant.addressPincode || "" : "",
        country: tenant.addressCountry || "India",
        industry: tenant.industry || "General Enterprise",
        timezone: tenant.timezone || "Asia/Kolkata",
        plan: tenant.plan,
        splashAnimationEnabled: Boolean(tenant.splashEnabled),
        logoUrl,
        peopleCount,
        locationCount,
        deptCount,
        supportEmail: "support@flowhrms.internal",
        supportPhone: "+91 80 4000 1200",
      },
    });
  } catch (err: unknown) {
    console.error("[api/v1/settings GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load company settings. Try again." },
      { status: 500 }
    );
  }
}

function text(v: unknown, max: number): string | undefined | null {
  if (v === undefined) return undefined;
  const s = String(v ?? "").trim();
  return s.length > max ? null : s;
}

/** Same guard as the web's settings actions: EMPLOYEES module + settings.manage. */
export async function PUT(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: "settings.manage" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;

    const body = await req.json().catch(() => ({}));
    const { splashAnimationEnabled, showAnimation } = body;

    const brandName = text(body.brandName, 160);
    const legalName = text(body.legalName, 120);
    const gstinRaw = text(body.gstin, 15);
    const gstin = typeof gstinRaw === "string" ? gstinRaw.toUpperCase() : gstinRaw;
    const address = text(body.address, 300);
    const city = text(body.city, 80);
    const state = text(body.state, 80);
    const pincode = text(body.pincode, 6);
    const country = text(body.country, 80);
    const industry = text(body.industry, 80);
    const timezone = text(body.timezone, 60);

    if ([brandName, legalName, gstin, address, city, state, pincode, country, industry, timezone].includes(null)) {
      return NextResponse.json({ ok: false, error: "One of the details is too long." }, { status: 400 });
    }
    if (gstin && !isGstin(gstin)) {
      return NextResponse.json(
        { ok: false, error: "That GSTIN doesn't look right. Check it, or leave it empty." },
        { status: 400 }
      );
    }
    if (pincode && !/^[1-9][0-9]{5}$/.test(pincode)) {
      return NextResponse.json({ ok: false, error: "Enter a 6-digit pincode." }, { status: 400 });
    }
    if (timezone !== undefined && !(TIMEZONES as readonly string[]).includes(timezone ?? "")) {
      return NextResponse.json({ ok: false, error: "Choose a supported time zone." }, { status: 400 });
    }

    const splashVal =
      typeof splashAnimationEnabled === "boolean"
        ? splashAnimationEnabled
        : typeof showAnimation === "boolean"
          ? showAnimation
          : undefined;

    const before = await db.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: {
        name: true,
        timezone: true,
        splashPath: true,
        splashEnabled: true,
        billingName: true,
        billingGstin: true,
        billingCity: true,
        billingState: true,
        industry: true,
      },
    });
    // As on the web (lib/branding/actions.ts): nothing to switch on without an animation.
    if (splashVal === true && !before.splashPath) {
      return NextResponse.json({ ok: false, error: "Upload an animation first." }, { status: 400 });
    }

    const updated = await db.tenant.update({
      where: { id: tenantId },
      data: {
        ...(brandName ? { name: brandName } : {}),
        ...(legalName !== undefined ? { billingName: legalName } : {}),
        ...(gstin !== undefined ? { billingGstin: gstin || null } : {}),
        ...(address !== undefined ? { billingAddress: address } : {}),
        ...(city !== undefined ? { billingCity: city, addressCity: city } : {}),
        ...(state !== undefined ? { billingState: state, addressState: state } : {}),
        ...(pincode !== undefined ? { billingPincode: pincode, addressPincode: pincode } : {}),
        ...(country !== undefined ? { addressCountry: country } : {}),
        ...(industry !== undefined ? { industry } : {}),
        ...(timezone ? { timezone } : {}),
        ...(splashVal !== undefined ? { splashEnabled: splashVal } : {}),
      },
    });

    await recordAuditEvent(session, {
      action: "settings.company_changed",
      entityType: "tenant",
      entityId: tenantId,
      before: {
        name: before.name,
        timezone: before.timezone,
        splashEnabled: before.splashEnabled,
        billingName: before.billingName,
        billingGstin: before.billingGstin,
        billingCity: before.billingCity,
        billingState: before.billingState,
        industry: before.industry,
      },
      after: {
        name: updated.name,
        timezone: updated.timezone,
        splashEnabled: updated.splashEnabled,
        billingName: updated.billingName,
        billingGstin: updated.billingGstin,
        billingCity: updated.billingCity,
        billingState: updated.billingState,
        industry: updated.industry,
      },
      metadata: { via: "mobile" },
    });

    return NextResponse.json({
      ok: true,
      message: "Company legal details and brand settings saved.",
      data: {
        brandName: updated.name,
        legalName: updated.billingName || updated.name,
        gstin: updated.billingGstin,
        address: updated.billingAddress,
        city: updated.billingCity,
        state: updated.billingState,
        pincode: updated.billingPincode,
        industry: updated.industry,
        timezone: updated.timezone,
        splashAnimationEnabled: updated.splashEnabled,
      },
    });
  } catch (err: unknown) {
    console.error("[api/v1/settings PUT]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't save company settings. Try again." },
      { status: 500 }
    );
  }
}
