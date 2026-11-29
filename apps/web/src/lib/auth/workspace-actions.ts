"use server";

import { z } from "zod";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { provisionTenant } from "@/lib/platform/provision";
import { loadTrialSettings } from "@/lib/platform/settings";
import { DEFAULT_TRIAL_DAYS } from "@/lib/platform/trial-length";
import { slugify } from "@/lib/platform/slug";
import { trialEndsAt } from "@/lib/signup/validate";
import { ACTIVE_TENANT_COOKIE } from "@/lib/auth/session";
import type { AvailableWorkspace } from "@/lib/auth/types";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import { choicesFor } from "@/lib/consent/chain";
import { appendConsents, requestMeta } from "@/lib/consent/record";
import { checkAnotherCompany } from "@/lib/signup/trial-eligibility";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

async function resolveCallerUser() {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return null;

  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();
  if (!authUser) return null;

  const db = getDb();
  const dbUser = await db.user.findUnique({
    where: { authUserId: authUser.id },
  });

  if (!dbUser || dbUser.status !== "ACTIVE") return null;
  return { dbUser, authUser };
}

/**
 * Switch the active workspace for the current authenticated user.
 * Validates that caller holds an ACTIVE membership in the requested workspace.
 */
export async function switchWorkspaceAction(
  targetTenantId: string
): Promise<{ ok: boolean; error?: string; tenantId?: string }> {
  try {
    if (!targetTenantId || !UUID_REGEX.test(targetTenantId)) {
      return { ok: false, error: "Invalid workspace identifier." };
    }

    const caller = await resolveCallerUser();
    if (!caller) {
      return { ok: false, error: "Authentication required to switch workspace." };
    }

    const db = getDb();
    const membership = await db.tenantMembership.findFirst({
      where: {
        userId: caller.dbUser.id,
        tenantId: targetTenantId,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
      },
      include: { tenant: true },
    });

    if (!membership) {
      return {
        ok: false,
        error: "Access denied. You do not hold an active membership in this workspace.",
      };
    }

    const cookieStore = await cookies();
    cookieStore.set(ACTIVE_TENANT_COOKIE, targetTenantId, {
      path: "/",
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 30 * 24 * 60 * 60,
    });

    revalidatePath("/", "layout");
    return { ok: true, tenantId: targetTenantId };
  } catch (err: unknown) {
    console.error("[switchWorkspaceAction]", err);
    return { ok: false, error: "Couldn't switch company. Please try again." };
  }
}

const createCompanySchema = z.object({
  companyName: z
    .string()
    .min(2, "Company name must be at least 2 characters.")
    .max(100, "Company name is too long."),
  industry: z.string().optional(),
  teamSize: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  /** Purpose keys ticked per notice, as on /start. */
  consents: z.object({
    account_holder: z.array(z.string()).max(20),
    customer_terms: z.array(z.string()).max(20),
  }),
});

/**
 * Creates an additional company workspace for an already-authenticated user.
 * Provisions the workspace atomically and assigns OWNER role without altering
 * existing memberships.
 */
export async function createCompanyAction(
  input: z.input<typeof createCompanySchema>
): Promise<{
  ok: boolean;
  error?: string;
  tenantId?: string;
  slug?: string;
  redirectTo?: string;
}> {
  try {
    const parsed = createCompanySchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid company details." };
    }

    // DPDP Act s.6: the same notices /start records, every required box ticked.
    const account = choicesFor(CURRENT_DOCUMENTS.account_holder, parsed.data.consents.account_holder);
    const company = choicesFor(CURRENT_DOCUMENTS.customer_terms, parsed.data.consents.customer_terms);
    if (!account.ok || !company.ok) {
      return { ok: false, error: "Tick every box marked Required to continue." };
    }

    const caller = await resolveCallerUser();
    if (!caller) {
      return { ok: false, error: "Authentication required to create a company workspace." };
    }

    const db = getDb();
    const meta = await requestMeta();
    const userEmail = caller.dbUser.email;
    if (!userEmail) {
      return { ok: false, error: "Your user account does not have an associated email address." };
    }

    // One free trial per person (lib/signup/trial-eligibility.ts).
    const refusal = await checkAnotherCompany(db, caller.dbUser.id);
    if (refusal) return { ok: false, error: refusal.message };

    const settings = await loadTrialSettings();
    const endsAt = trialEndsAt(new Date(), settings.days || DEFAULT_TRIAL_DAYS);
    const slug = await uniqueSlug(parsed.data.companyName);

    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
    const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
    const origin = `${proto}://${host}`;

    const provisionResult = await provisionTenant(db, {
      name: parsed.data.companyName.trim(),
      ownerEmail: userEmail,
      ownerName: caller.dbUser.displayName || userEmail.split("@")[0],
      slug,
      origin,
      actor: { type: "USER", userId: caller.dbUser.id, via: "workspace-action /create-company" },
      enabledModules: settings.modules,
      trial: {
        endsAt,
        ownerPhone: caller.dbUser.phone || "",
        profile: {
          industry: parsed.data.industry || "Logistics",
          staffCount: parseInt(parsed.data.teamSize || "15", 10) || 15,
          addressPincode: "110001",
          addressCity: parsed.data.city || "New Delhi",
          addressState: parsed.data.state || "Delhi",
          addressCountry: "India",
          signupRole: "Owner / Proprietor",
          signupHeardFrom: null,
        },
      },
      // Consent inside the company's own transaction, as on /start: no
      // company exists without its owner's recorded consent.
      onCreated: async (tx, created) => {
        const base = {
          subject: "ACCOUNT_HOLDER" as const,
          action: "GRANTED" as const,
          userId: created.userId,
          email: userEmail,
          tenantId: created.tenantId,
          tenantName: parsed.data.companyName.trim(),
          method: "checkbox+submit:/onboarding",
          ...meta,
        };
        await appendConsents(tx, [
          { ...base, noticeKey: "account_holder", purposes: account.choices },
          {
            ...base,
            noticeKey: "customer_terms",
            purposes: company.choices,
            withDocuments: ["terms", "privacy"],
          },
        ]);
      },
    });

    if (!provisionResult.ok) {
      return { ok: false, error: provisionResult.error };
    }

    // Ensure the owner's membership in the new workspace is ACTIVE.
    // (provisionTenant already records the tenant.created audit event.)
    await db.tenantMembership.updateMany({
      where: { tenantId: provisionResult.tenantId, userId: caller.dbUser.id },
      data: { status: "ACTIVE" },
    });

    // Set the new company as the active workspace cookie
    const cookieStore = await cookies();
    cookieStore.set(ACTIVE_TENANT_COOKIE, provisionResult.tenantId, {
      path: "/",
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 30 * 24 * 60 * 60,
    });

    revalidatePath("/", "layout");
    return {
      ok: true,
      tenantId: provisionResult.tenantId,
      slug: provisionResult.slug,
      redirectTo: "/admin",
    };
  } catch (err: unknown) {
    console.error("[createCompanyAction]", err);
    return {
      ok: false,
      error: "We couldn't set up your company just now. Nothing was saved — please try again in a minute.",
    };
  }
}

/**
 * List all workspaces accessible by the current user.
 */
export async function listWorkspacesAction(): Promise<{
  ok: boolean;
  workspaces: AvailableWorkspace[];
  error?: string;
}> {
  try {
    const caller = await resolveCallerUser();
    if (!caller) {
      return { ok: false, workspaces: [], error: "Authentication required." };
    }

    const cookieStore = await cookies();
    const activeTenantId = cookieStore.get(ACTIVE_TENANT_COOKIE)?.value;

    const db = getDb();
    const memberships = await db.tenantMembership.findMany({
      where: {
        userId: caller.dbUser.id,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
      },
      include: { tenant: true, role: true },
      orderBy: { createdAt: "asc" },
    });

    const activeId =
      memberships.find((m) => m.tenantId === activeTenantId)?.tenantId ??
      memberships[0]?.tenantId;

    const workspaces: AvailableWorkspace[] = memberships.map((m) => ({
      tenantId: m.tenantId,
      tenantSlug: m.tenant.slug,
      tenantName: m.tenant.name,
      roleKey: m.role.key,
      roleName: m.role.name,
      isActiveWorkspace: m.tenantId === activeId,
    }));

    return { ok: true, workspaces };
  } catch (err: unknown) {
    console.error("[listWorkspacesAction]", err);
    return { ok: false, workspaces: [], error: "Couldn't load your companies. Please try again." };
  }
}
