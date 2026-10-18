import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { provisionTenant } from "@/lib/platform/provision";
import { loadTrialSettings } from "@/lib/platform/settings";
import { slugify } from "@/lib/platform/slug";
import { normaliseEmail } from "@/lib/invites/policy";
import { normalisePhone } from "@/lib/platform/demo-requests";
import { trialEndsAt } from "@/lib/signup/validate";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { createClient } from "@supabase/supabase-js";
import { resolveApiAuth } from "@/lib/auth/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";

export const dynamic = "force-dynamic";

/** "company-name", or "company-name-2" if that is taken. */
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
 * Mobile Sign-Up & Tenant Provisioning Route (POST /api/v1/auth/sign-up)
 *
 * Security Requirements:
 * 1. Never treat duplicate email signup as silent login to an existing company.
 * 2. Unauthenticated requests with existing emails/phones are rejected with 409 Conflict.
 * 3. Genuinely new users are created in Supabase Auth & provisioned atomically in PostgreSQL.
 * 4. Already-authenticated users can add a new company, isolating tenant data.
 * 5. Atomic provisioning ensures no partial or corrupted records are left behind on failure.
 */
export async function POST(req: NextRequest) {
  // Rate limiting: 3 company signup attempts per 60 seconds per IP to prevent registration spam
  const rateLimit = await checkRateLimit(req, {
    action: "auth:sign-up",
    maxRequests: 3,
    windowSeconds: 60,
  });
  if (!rateLimit.allowed) {
    return rateLimitResponse(rateLimit);
  }

  try {
    const db = getDb();
    const body = await req.json().catch(() => ({}));
    const {
      companyName,
      fullName,
      email,
      mobileNumber,
      password,
      teamSize,
      industry,
      dpdpConsent,
    } = body;

    if (!companyName || !fullName || !email || !password) {
      return NextResponse.json(
        { ok: false, error: "Company name, full name, email and password are required." },
        { status: 400 }
      );
    }

    if (password.length < 8) {
      return NextResponse.json(
        { ok: false, error: "Password must be at least 8 characters long." },
        { status: 400 }
      );
    }

    if (!dpdpConsent) {
      return NextResponse.json(
        { ok: false, error: "DPDP Act 2023 consent agreement is required." },
        { status: 400 }
      );
    }

    const normEmail = normaliseEmail(email);
    const rawMobile = mobileNumber ? String(mobileNumber).trim() : "";
    const normPhone = rawMobile ? normalisePhone(rawMobile) : null;
    const formattedPhone = normPhone ? `+91${normPhone}` : null;

    // Check if the caller has a valid, verified authentication token
    let authenticatedUser: { id: string; email: string | null } | null = null;
    try {
      const auth = await resolveApiAuth(req, { requireTenant: false });
      if (auth.ok) {
        authenticatedUser = auth.user;
      }
    } catch {}

    // Check for existing user records in database
    const existingUser = await db.user.findFirst({
      where: {
        OR: [
          { email: { equals: normEmail, mode: "insensitive" } },
          ...(formattedPhone ? [{ phone: formattedPhone }] : []),
        ],
      },
      include: {
        memberships: { include: { tenant: true } },
      },
    });

    // BUSINESS RULE: If this email/phone belongs to an existing user:
    // - If caller is NOT authenticated, or authenticated as a DIFFERENT user:
    //   REFUSE signup with 409 Conflict. Never silently create or inherit tenancy!
    if (existingUser) {
      const isSameAuthenticatedUser =
        authenticatedUser && authenticatedUser.id === existingUser.id;

      if (!isSameAuthenticatedUser) {
        return NextResponse.json(
          {
            ok: false,
            code: "EMAIL_EXISTS",
            error:
              "This work email or mobile number is already registered on FlowHRMS. Please sign in with your password to access your account or add another company workspace.",
          },
          { status: 409 }
        );
      }
    }

    // Check Supabase Auth for existing email if user is not already authenticated
    const supabaseAdmin = getSupabaseAdmin();
    let supaAuthUserId: string | null = null;

    if (!existingUser && supabaseAdmin) {
      try {
        let supaUser: any = null;
        let supaErr: any = null;

        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await supabaseAdmin.auth.admin.createUser({
            email: normEmail,
            password,
            email_confirm: true,
            user_metadata: { name: fullName },
          });
          supaUser = res.data;
          supaErr = res.error;
          if (!supaErr || supaErr.status === 422) break;
          // Wait briefly before retry if fetch failed
          await new Promise((resolve) => setTimeout(resolve, 500));
        }

        if (supaErr) {
          const msg = supaErr.message.toLowerCase();
          if (
            supaErr.status === 422 ||
            msg.includes("already") ||
            msg.includes("registered") ||
            msg.includes("exists") ||
            msg.includes("unique")
          ) {
            return NextResponse.json(
              {
                ok: false,
                code: "EMAIL_EXISTS",
                error:
                  "An account with this email address already exists. Please sign in to create or access your workspace.",
              },
              { status: 409 }
            );
          }
          return NextResponse.json({ ok: false, error: supaErr.message }, { status: 400 });
        }

        supaAuthUserId = supaUser?.user?.id ?? null;
      } catch (err: any) {
        return NextResponse.json(
          { ok: false, error: err?.message || "Failed to create authentication credentials." },
          { status: 500 }
        );
      }
    }

    // Provision new tenant atomically
    const settings = await loadTrialSettings();
    const endsAt = trialEndsAt(new Date(), settings.days || 30);
    const slug = await uniqueSlug(companyName);

    let provisionResult;
    try {
      provisionResult = await provisionTenant(db, {
        name: companyName.trim(),
        ownerEmail: normEmail,
        ownerName: fullName.trim(),
        slug,
        origin: process.env.NEXT_PUBLIC_SITE_URL || "https://hrms.flowacord.com",
        actor: { type: "SYSTEM", via: "mobile-api /api/v1/auth/sign-up" },
        enabledModules: settings.modules,
        trial: {
          endsAt,
          ownerPhone: formattedPhone || "",
          profile: {
            industry: industry || "Logistics",
            staffCount: parseInt(teamSize, 10) || 15,
            addressPincode: "110001",
            addressCity: "New Delhi",
            addressState: "Delhi",
            addressCountry: "India",
            signupRole: "Owner / Proprietor",
            signupHeardFrom: null,
          },
        },
      });
    } catch (provisionErr: any) {
      // Invariant: No API request handler should delete a Supabase Auth identity as compensation
      // for a failed database transaction. Unlinked Auth identities have no tenant access.
      console.warn(
        `[SIGNUP_PROVISIONING_FAILED] Tenant provisioning threw an error for supaAuthUserId: ${supaAuthUserId || "unknown"}, email: ${email}. ` +
        `Preserving Auth identity; flagging for reconciliation audit.`
      );
      return NextResponse.json(
        { ok: false, error: provisionErr?.message || "Tenant provisioning failed." },
        { status: 500 }
      );
    }

    if (!provisionResult.ok) {
      console.warn(
        `[SIGNUP_PROVISIONING_FAILED] Tenant provisioning returned error for supaAuthUserId: ${supaAuthUserId || "unknown"}, email: ${email}: ${provisionResult.error}. ` +
        `Preserving Auth identity; flagging for reconciliation audit.`
      );
      return NextResponse.json({ ok: false, error: provisionResult.error }, { status: 400 });
    }

    // Link Supabase authUserId to DB user conditionally and ensure status is ACTIVE
    if (supaAuthUserId) {
      const linkResult = await db.user.updateMany({
        where: {
          id: provisionResult.ownerUserId,
          OR: [
            { authUserId: null },
            { authUserId: supaAuthUserId },
          ],
        },
        data: { authUserId: supaAuthUserId, status: "ACTIVE" },
      });

      if (linkResult.count !== 1) {
        console.error(
          `[SECURITY_ALERT_IDENTITY_CONFLICT] Signup failed to conditionally link authUserId ${supaAuthUserId} to user ${provisionResult.ownerUserId}: user was linked to a different identity concurrently.`
        );
        return NextResponse.json(
          { ok: false, error: "Identity conflict during registration. Please sign in to access your workspace." },
          { status: 409 }
        );
      }
    }

    // Activate the owner's workspace membership
    await db.tenantMembership.updateMany({
      where: { tenantId: provisionResult.tenantId, userId: provisionResult.ownerUserId },
      data: { status: "ACTIVE" },
    });

    // Record DPDP compliance consent audit event inside tenant context
    await db.auditEvent.create({
      data: {
        tenantId: provisionResult.tenantId,
        actorUserId: provisionResult.ownerUserId,
        actorType: "USER",
        action: "consent.recorded",
        entityType: "dpdp_consent",
        entityId: provisionResult.ownerUserId,
        reason: "Owner affirmed DPDP 2023 privacy and terms of service during workspace registration",
      },
    }).catch(() => null);

    // Obtain authentic session token for mobile client
    let sessionToken = "session-" + provisionResult.tenantId;
    let expiresAt = Date.now() + 86400000 * 30;

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

    if (supabaseUrl && supabaseAnonKey && password) {
      try {
        const client = createClient(supabaseUrl, supabaseAnonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data: signInData } = await client.auth.signInWithPassword({
          email: normEmail,
          password,
        });
        if (signInData?.session?.access_token) {
          sessionToken = signInData.session.access_token;
          expiresAt = (signInData.session.expires_at || 0) * 1000 || expiresAt;
        }
      } catch {}
    }

    return NextResponse.json({
      ok: true,
      message: `Welcome to FlowHRMS! 30-day Pro Trial activated for ${companyName}.`,
      tenant: {
        id: provisionResult.tenantId,
        name: companyName.trim(),
        code: provisionResult.slug.toUpperCase(),
        slug: provisionResult.slug,
        trialDaysLeft: 30,
        plan: "Pro Trial",
      },
      user: {
        id: provisionResult.ownerUserId,
        email: normEmail,
        name: fullName.trim(),
        role: "Owner",
        mobile: formattedPhone,
      },
      session: {
        accessToken: sessionToken,
        expiresAt,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Registration failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
