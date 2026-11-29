import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { provisionTenant } from "@/lib/platform/provision";
import { loadTrialSettings } from "@/lib/platform/settings";
import { DEFAULT_TRIAL_DAYS } from "@/lib/platform/trial-length";
import { slugify } from "@/lib/platform/slug";
import { trialEndsAt } from "@/lib/signup/validate";
import { requestMeta } from "@/lib/consent/record";
import { appendOwnerConsents, ownerConsentChoicesFromBody } from "@/lib/consent/owner";
import { checkAnotherCompany } from "@/lib/signup/trial-eligibility";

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
    // Listing one's own companies must work whatever state the current one is in.
    const auth = await resolveApiAuth(req, {
      requireTenant: false,
      allowPaused: true,
      allowConsentPending: true,
    });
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
      isOwner: m.role.key === "OWNER",
      isActive: activeTenantId ? m.tenantId === activeTenantId : m.tenantId === memberships[0]?.tenantId,
    }));

    return NextResponse.json({
      ok: true,
      tenants,
    });
  } catch (err: unknown) {
    console.error("[api/v1/tenants GET]", err);
    return NextResponse.json(
      { ok: false, error: "Couldn't load your companies. Please try again." },
      { status: 500 }
    );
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
    // Creating a NEW company doesn't depend on the state of the current one;
    // the new company's own consent is recorded below.
    const auth = await resolveApiAuth(req, {
      requireTenant: false,
      allowPaused: true,
      allowConsentPending: true,
    });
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

    // One free trial per person (lib/signup/trial-eligibility.ts).
    const refusal = await checkAnotherCompany(db, userId);
    if (refusal) {
      return NextResponse.json({ ok: false, code: refusal.code, error: refusal.message }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const { companyName, industry, teamSize, city, state } = body;

    if (!companyName || typeof companyName !== "string" || companyName.trim().length < 2) {
      return NextResponse.json(
        { ok: false, error: "Company name must be at least 2 characters long." },
        { status: 400 }
      );
    }

    // DPDP Act s.6: the owner's consent for this company, as on /start.
    const consentChoices = ownerConsentChoicesFromBody({
      consents: body.consents,
      dpdpConsent: body.dpdpConsent,
    });
    if (!consentChoices.ok) {
      return NextResponse.json(
        { ok: false, error: "DPDP Act 2023 consent agreement is required." },
        { status: 400 }
      );
    }
    const meta = await requestMeta();

    const settings = await loadTrialSettings();
    const endsAt = trialEndsAt(new Date(), settings.days || DEFAULT_TRIAL_DAYS);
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
      // Consent inside the company's own transaction (provisionTenant also
      // records the creation in the activity log).
      onCreated: (tx, created) =>
        appendOwnerConsents(tx, {
          choices: consentChoices,
          userId: created.userId,
          email: userEmail,
          tenantId: created.tenantId,
          tenantName: companyName.trim(),
          method: "checkbox+submit:/api/v1/tenants",
          ...meta,
        }),
    });

    if (!provisionResult.ok) {
      return NextResponse.json({ ok: false, error: provisionResult.error }, { status: 400 });
    }

    // Ensure the owner's membership in the new workspace is ACTIVE
    await db.tenantMembership.updateMany({
      where: { tenantId: provisionResult.tenantId, userId },
      data: { status: "ACTIVE" },
    });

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
    console.error("[api/v1/tenants POST]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't set up the company just now. Nothing was saved — please try again in a minute." },
      { status: 500 }
    );
  }
}
