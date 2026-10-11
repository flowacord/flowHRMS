import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Mobile & Web Company Settings API (GET & PUT /api/v1/settings)
 * Directly wired to the live PostgreSQL `Tenant` table.
 */
export async function GET(req: NextRequest) {
  try {
    const db = getDb();
    const headerEmail = req.headers.get("x-user-email");
    const headerUserId = req.headers.get("x-user-id");
    const headerTenantId = req.headers.get("x-tenant-id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;

    if (!tenantId && (headerEmail || headerUserId)) {
      const user = await db.user.findFirst({
        where: headerEmail
          ? { email: { equals: headerEmail, mode: "insensitive" } }
          : isUuid(headerUserId)
            ? { id: headerUserId! }
            : undefined,
        include: { memberships: { take: 1 } },
      }).catch(() => null);
      tenantId = user?.memberships?.[0]?.tenantId ?? null;
    }

    if (!tenantId) {
      tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9";
    }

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

    return NextResponse.json({
      ok: true,
      data: {
        tenantId: tenant.id,
        slug: tenant.slug,
        brandName: tenant.name,
        legalName: tenant.billingName || tenant.name,
        gstin: tenant.billingGstin || "",
        address: tenant.billingAddress || "",
        city: tenant.billingCity || tenant.addressCity || "",
        state: tenant.billingState || tenant.addressState || "",
        pincode: tenant.billingPincode || tenant.addressPincode || "",
        country: tenant.addressCountry || "India",
        industry: tenant.industry || "General Enterprise",
        timezone: tenant.timezone || "Asia/Kolkata",
        plan: tenant.plan,
        splashAnimationEnabled: Boolean(tenant.splashEnabled),
        logoUrl: tenant.logoPath || null,
        peopleCount,
        locationCount,
        deptCount,
        supportEmail: "support@flowhrms.internal",
        supportPhone: "+91 80 4000 1200",
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load company settings";
    console.error("GET /api/v1/settings error:", err);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const db = getDb();
    const headerEmail = req.headers.get("x-user-email");
    const headerUserId = req.headers.get("x-user-id");
    const headerTenantId = req.headers.get("x-tenant-id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;

    if (!tenantId && (headerEmail || headerUserId)) {
      const user = await db.user.findFirst({
        where: headerEmail
          ? { email: { equals: headerEmail, mode: "insensitive" } }
          : isUuid(headerUserId)
            ? { id: headerUserId! }
            : undefined,
        include: { memberships: { take: 1 } },
      }).catch(() => null);
      tenantId = user?.memberships?.[0]?.tenantId ?? null;
    }

    if (!tenantId) {
      tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9";
    }

    const body = await req.json().catch(() => ({}));
    const {
      brandName,
      legalName,
      gstin,
      address,
      city,
      state,
      pincode,
      country,
      industry,
      timezone,
      splashAnimationEnabled,
      showAnimation,
    } = body;

    const splashVal =
      typeof splashAnimationEnabled === "boolean"
        ? splashAnimationEnabled
        : typeof showAnimation === "boolean"
          ? showAnimation
          : undefined;

    const updated = await db.tenant.update({
      where: { id: tenantId },
      data: {
        ...(brandName ? { name: String(brandName).trim() } : {}),
        ...(legalName !== undefined ? { billingName: String(legalName).trim() } : {}),
        ...(gstin !== undefined ? { billingGstin: String(gstin).trim().toUpperCase() } : {}),
        ...(address !== undefined ? { billingAddress: String(address).trim() } : {}),
        ...(city !== undefined
          ? { billingCity: String(city).trim(), addressCity: String(city).trim() }
          : {}),
        ...(state !== undefined
          ? { billingState: String(state).trim(), addressState: String(state).trim() }
          : {}),
        ...(pincode !== undefined
          ? { billingPincode: String(pincode).trim(), addressPincode: String(pincode).trim() }
          : {}),
        ...(country !== undefined ? { addressCountry: String(country).trim() } : {}),
        ...(industry !== undefined ? { industry: String(industry).trim() } : {}),
        ...(timezone !== undefined ? { timezone: String(timezone).trim() } : {}),
        ...(splashVal !== undefined ? { splashEnabled: splashVal } : {}),
      },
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
    const message = err instanceof Error ? err.message : "Failed to update company settings";
    console.error("PUT /api/v1/settings error:", err);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
