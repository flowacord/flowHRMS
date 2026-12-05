import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { provisionTenant } from "@/lib/platform/provision";
import { loadTrialSettings } from "@/lib/platform/settings";
import { DEFAULT_TRIAL_DAYS } from "@/lib/platform/trial-length";
import { slugify } from "@/lib/platform/slug";
import { appSignUpSchema, fieldErrors, maskMobile } from "@flowhrms/validation";
import { trialEndsAt } from "@/lib/signup/validate";
import { checkAnotherCompany } from "@/lib/signup/trial-eligibility";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { createClient } from "@supabase/supabase-js";
import type { AuthError, UserResponse } from "@supabase/supabase-js";
import { resolveApiAuth } from "@/lib/auth/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";
import { requestMeta } from "@/lib/consent/record";
import {
  OWNER_CONSENT_KEYS,
  appendOwnerConsents,
  ownerConsentChoicesFromBody,
  ownerNoticesReady,
} from "@/lib/consent/owner";
import { CONSENT_CODES, shownNoticesSchema } from "@flowhrms/validation";
import { leftOverSignIn } from "@/lib/signup/left-over-sign-in";
import { sendOwnerVerification } from "@/lib/signup/owner-verification";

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
    const { dpdpConsent } = body;

    // The shared sign-up rules (@flowhrms/validation appSignUpSchema): the
    // same company name, name, email and Indian mobile rules as the web's
    // /start, and the new-password rule.
    const parsed = appSignUpSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Check the sign-up details.",
          fieldErrors: fieldErrors(parsed.error),
        },
        { status: 400 }
      );
    }
    const { companyName, fullName, email, mobileNumber, password, teamSize, industry } = parsed.data;

    // DPDP Act s.6: the same two notices the web sign-up (/start) records.
    const consentChoices = ownerConsentChoicesFromBody({ consents: body.consents, dpdpConsent });
    if (!consentChoices.ok) {
      return NextResponse.json(
        { ok: false, error: "DPDP Act 2023 consent agreement is required." },
        { status: 400 }
      );
    }
    const meta = await requestMeta();

    // Trimmed and lower-cased by the schema; the mobile is 10 digits.
    const normEmail = email;
    const formattedPhone = mobileNumber ? `+91${mobileNumber}` : null;

    // Check if the caller has a valid, verified authentication token
    let authenticatedUser: { id: string; email: string | null } | null = null;
    try {
      // Who is asking, whatever state their current company is in. Whether
      // they may add another company is decided below (one free trial per
      // person, lib/signup/trial-eligibility.ts).
      const auth = await resolveApiAuth(req, {
        requireTenant: false,
        allowPaused: true,
        allowConsentPending: true,
      });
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

      // The same person adding a company: one free trial per person.
      const refusal = await checkAnotherCompany(db, existingUser.id);
      if (refusal) {
        return NextResponse.json({ ok: false, code: refusal.code, error: refusal.message }, { status: 403 });
      }
    }

    // Every notice the company's consent records point at — the two accepted
    // here AND the Terms and Privacy Policy linked to them — must be published
    // before anything is created: otherwise the consent write fails AFTER the
    // sign-in exists. (Checking only the first two let a missing Privacy
    // Policy v5 through, and left sign-ins with no company.)
    let published: Awaited<ReturnType<typeof ownerNoticesReady>>;
    try {
      published = await ownerNoticesReady();
    } catch (noticeErr) {
      console.error("[MOBILE_SIGN_UP] Notices not ready:", noticeErr);
      return NextResponse.json(
        { ok: false, error: "Sign-up is briefly unavailable. Please try again in a few minutes." },
        { status: 503 }
      );
    }

    // The owner agrees to the exact texts the app showed (GET
    // /api/v1/auth/sign-up/notices). Checked before anything is made, so a
    // notice published while they read — or an app too old to say what it
    // showed — creates nothing.
    const shownParsed = shownNoticesSchema.safeParse(body.shown);
    const shown = shownParsed.success ? shownParsed.data : {};
    if (OWNER_CONSENT_KEYS.some((key) => !shown[key])) {
      return NextResponse.json(
        {
          ok: false,
          code: CONSENT_CODES.appUpdateRequired,
          error: "Please update the FlowHRMS app to create a company, or sign up at hrms.flowacord.com.",
        },
        { status: 400 }
      );
    }
    if (
      OWNER_CONSENT_KEYS.some(
        (key) => shown[key].version !== published[key]?.version || shown[key].sha256 !== published[key]?.sha256
      )
    ) {
      return NextResponse.json(
        {
          ok: false,
          code: CONSENT_CODES.noticeChanged,
          error: "The privacy notices have just been updated. Please read them again before creating your company.",
        },
        { status: 409 }
      );
    }

    // Check Supabase Auth for existing email if user is not already authenticated
    const supabaseAdmin = getSupabaseAdmin();
    let supaAuthUserId: string | null = null;

    if (!existingUser && supabaseAdmin) {
      try {
        let supaUser: UserResponse["data"] | null = null;
        let supaErr: AuthError | null = null;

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
          const exists =
            supaErr.status === 422 ||
            msg.includes("already") ||
            msg.includes("registered") ||
            msg.includes("exists") ||
            msg.includes("unique");
          // An earlier attempt may have made this sign-in and then failed to
          // set up the company: carry on with it, if the password proves it's
          // theirs and it belongs to no FlowHRMS account.
          const leftOver = exists ? await leftOverSignIn(normEmail, password) : null;
          if (leftOver) {
            console.info(`[MOBILE_SIGN_UP] Continuing with the unlinked sign-in ${leftOver} an earlier attempt left.`);
            supaAuthUserId = leftOver;
          } else if (exists) {
            return NextResponse.json(
              {
                ok: false,
                code: "EMAIL_EXISTS",
                error:
                  "An account with this email address already exists. Please sign in to create or access your workspace.",
              },
              { status: 409 }
            );
          } else {
            console.error("[MOBILE_SIGN_UP] Auth account creation failed:", supaErr.message);
            return NextResponse.json(
              { ok: false, error: "We couldn't create your sign-in. Please try again." },
              { status: 400 }
            );
          }
        } else {
          supaAuthUserId = supaUser?.user?.id ?? null;
        }
      } catch (err: unknown) {
        console.error("[MOBILE_SIGN_UP] Auth account creation threw:", err);
        return NextResponse.json(
          { ok: false, error: "We couldn't create your sign-in. Please try again." },
          { status: 500 }
        );
      }
    }

    // Provision new tenant atomically
    const settings = await loadTrialSettings();
    const trialDays = settings.days || DEFAULT_TRIAL_DAYS;
    const endsAt = trialEndsAt(new Date(), trialDays);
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
            staffCount: parseInt(String(teamSize ?? ""), 10) || 15,
            addressPincode: "110001",
            addressCity: "New Delhi",
            addressState: "Delhi",
            addressCountry: "India",
            signupRole: "Owner / Proprietor",
            signupHeardFrom: null,
          },
        },
        // Consent is written inside the company's own transaction: no company
        // exists without its registrant's recorded consent (as on the web).
        onCreated: (tx, created) =>
          appendOwnerConsents(tx, {
            choices: consentChoices,
            userId: created.userId,
            email: normEmail,
            tenantId: created.tenantId,
            tenantName: companyName.trim(),
            method: "checkbox+submit:/api/v1/auth/sign-up",
            shown,
            ...meta,
          }),
      });
    } catch (provisionErr: unknown) {
      // Invariant: No API request handler should delete a Supabase Auth identity as compensation
      // for a failed database transaction. Unlinked Auth identities have no tenant access.
      console.error(
        `[SIGNUP_PROVISIONING_FAILED] Tenant provisioning threw for supaAuthUserId: ${supaAuthUserId || "unknown"}. ` +
        `Preserving Auth identity; flagging for reconciliation audit.`,
        provisionErr,
      );
      return NextResponse.json(
        { ok: false, error: "We couldn't set up your company just now. Nothing was saved — please try again in a minute." },
        { status: 500 }
      );
    }

    if (!provisionResult.ok) {
      console.warn(
        `[SIGNUP_PROVISIONING_FAILED] Tenant provisioning refused for supaAuthUserId: ${supaAuthUserId || "unknown"}: ${provisionResult.error}. ` +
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

    // Prove the email address, as the web sign-up does: until the owner opens
    // the link, the company can't invite staff.
    await sendOwnerVerification({
      tenantId: provisionResult.tenantId,
      userId: provisionResult.ownerUserId,
      email: normEmail,
      name: fullName.trim(),
      companyName: companyName.trim(),
      trialEndsAt: endsAt,
    }).catch((err) => console.error("[MOBILE_SIGN_UP] Verification email failed:", err));

    // A real session token, or none: the app then asks the person to sign in.
    let sessionToken: string | null = null;
    let refreshToken: string | null = null;
    let expiresAt: number | null = null;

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
          refreshToken = signInData.session.refresh_token ?? null;
          expiresAt = (signInData.session.expires_at || 0) * 1000 || null;
        }
      } catch {}
    }

    return NextResponse.json({
      ok: true,
      message: `Welcome to FlowHRMS! ${trialDays}-day Pro Trial activated for ${companyName}.`,
      tenant: {
        id: provisionResult.tenantId,
        name: companyName.trim(),
        code: provisionResult.slug.toUpperCase(),
        slug: provisionResult.slug,
        trialDaysLeft: trialDays,
        plan: "Pro Trial",
      },
      user: {
        id: provisionResult.ownerUserId,
        email: normEmail,
        name: fullName.trim(),
        role: "Owner",
        mobile: maskMobile(formattedPhone),
      },
      session: {
        accessToken: sessionToken,
        refreshToken,
        expiresAt,
      },
    });
  } catch (err: unknown) {
    console.error("[MOBILE_SIGN_UP]", err);
    return NextResponse.json(
      { ok: false, error: "Registration failed. Please try again." },
      { status: 500 }
    );
  }
}
