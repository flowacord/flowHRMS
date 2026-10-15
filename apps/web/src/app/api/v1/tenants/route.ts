import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { provisionTenant } from "@/lib/platform/provision";
import { loadTrialSettings } from "@/lib/platform/settings";
import { slugify } from "@/lib/platform/slug";
import { trialEndsAt } from "@/lib/signup/validate";

export const dynamic = "force-dynamic";

async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name) || "company";
  const taken = new Set(
    (
      await getDb().tenant.findMany({
        where: { slug: { startsWith: base } },
        select: { slug: true },
      })
    ).map((t) => t.slug)
  );
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
  return `${base}-${Date.now()}`;
}

/**
 * GET /api/v1/tenants
 * Lists all active tenant workspaces belonging to the authenticated caller.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { requireTenant: false });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const userId = auth.user.id;

    const memberships = await db.tenantMembership.findMany({
      where: {
        userId,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
      },
      include: {
        tenant: true,
        role: true,
      },
      orderBy: { createdAt: "asc" },
    });

    const activeTenantId = req.headers.get("x-tenant-id") || req.nextUrl.searchParams.get("tenantId");

    const tenants = memberships.map((m) => ({
      id: m.tenant.id,
      name: m.tenant.name,
      slug: m.tenant.slug,
      plan: m.tenant.plan,
      role: {
        id: m.role.id,
        key: m.role.key,
        name: m.role.name,
      },
      isOwner: m.role.key === "OWNER" || m.role.key === "SUPER_ADMIN",
      isActive: activeTenantId ? m.tenantId === activeTenantId : m.tenantId === memberships[0]?.tenantId,
    }));

    return NextResponse.json({
      ok: true,
      tenants,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to fetch workspaces";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

/**
 * POST /api/v1/tenants
 * Authenticated company workspace creation.
 * Creates an additional company workspace for the authenticated user, assigns OWNER role,
 * and leaves existing memberships untouched.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { requireTenant: false });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const userId = auth.user.id;
    const userEmail = auth.user.email;

    if (!userEmail) {
      return NextResponse.json(
        { ok: false, error: "Your account must have an associated email address to create a workspace." },
        { status: 400 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { companyName, industry, teamSize, city, state } = body;

    if (!companyName || typeof companyName !== "string" || companyName.trim().length < 2) {
      return NextResponse.json(
        { ok: false, error: "Company name must be at least 2 characters long." },
        { status: 400 }
      );
    }

    const settings = await loadTrialSettings();
    const endsAt = trialEndsAt(new Date(), settings.days || 30);
    const slug = await uniqueSlug(companyName);

    const provisionResult = await provisionTenant(db, {
      name: companyName.trim(),
      ownerEmail: userEmail,
      ownerName: auth.user.displayName || userEmail.split("@")[0],
      slug,
      origin: process.env.NEXT_PUBLIC_SITE_URL || "https://hrms.flowacord.com",
      actor: { type: "USER", userId, via: "api /api/v1/tenants" },
      enabledModules: settings.modules,
      trial: {
        endsAt,
        ownerPhone: "",
        profile: {
          industry: industry || "Logistics",
          staffCount: parseInt(teamSize, 10) || 15,
          addressPincode: "110001",
          addressCity: city || "New Delhi",
          addressState: state || "Delhi",
          addressCountry: "India",
          signupRole: "Owner / Proprietor",
          signupHeardFrom: null,
        },
      },
    });

    if (!provisionResult.ok) {
      return NextResponse.json({ ok: false, error: provisionResult.error }, { status: 400 });
    }

    // Ensure the owner's membership in the new workspace is ACTIVE
    await db.tenantMembership.updateMany({
      where: { tenantId: provisionResult.tenantId, userId },
      data: { status: "ACTIVE" },
    });

    // Record DPDP / creation audit event
    await db.auditEvent.create({
      data: {
        tenantId: provisionResult.tenantId,
        actorUserId: userId,
        actorType: "USER",
        action: "tenant.created",
        entityType: "tenant",
        entityId: provisionResult.tenantId,
        reason: "User created additional company workspace via API",
        metadata: {
          companyName: companyName.trim(),
          slug: provisionResult.slug,
        },
      },
    }).catch(() => null);

    return NextResponse.json({
      ok: true,
      message: `Workspace "${companyName.trim()}" successfully created.`,
      tenant: {
        id: provisionResult.tenantId,
        name: companyName.trim(),
        slug: provisionResult.slug,
        plan: "Pro Trial",
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to create workspace";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
