import { NextRequest, NextResponse } from "next/server";
import { fieldErrors, signInSchema } from "@flowhrms/validation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getDb } from "@/lib/db";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";
import { mediaUrl } from "@/lib/media/urls";

export const dynamic = "force-dynamic";

/** The signed-in user's profile returned to the mobile app. */
interface SignInProfile {
  id: string;
  email: string | undefined;
  name: string;
  role: string;
  employeeCode: string;
  photoUrl: string | null;
  photoPath: string | null;
  tenant: { id: string; name: string; code: string };
}

/**
 * Mobile Sign-In Route (POST /api/v1/auth/sign-in)
 * Validates credentials via Supabase Auth. There are no demo accounts.
 *
 * WHY THIS EXISTS (and why the web works differently):
 * The web app signs in CLIENT-SIDE — the browser calls Supabase Auth
 * directly (see SignInForm.tsx → supabase.auth.signInWithPassword).
 * That works because the browser has cookies and can store a session.
 *
 * The mobile app (Expo Go) cannot use Supabase's cookie-based browser
 * flow. Instead it calls THIS server route, which tries Supabase Auth
 * server-side, then returns the session token for the app to store
 * in SecureStore. If Supabase Auth is unavailable (paused project,
 * placeholder keys, timeout), sign-in fails with 401.
 */
export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-email, x-user-id, x-tenant-id",
    },
  });
}

export async function POST(req: NextRequest) {
  // Rate limiting: 5 attempts per 60 seconds per IP to prevent credential stuffing
  const rateLimit = await checkRateLimit(req, {
    action: "auth:sign-in",
    maxRequests: 5,
    windowSeconds: 60,
  });
  if (!rateLimit.allowed) {
    return rateLimitResponse(rateLimit);
  }

  const startTime = Date.now();
  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("📱 POST /api/v1/auth/sign-in");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

  try {
    const body = await req.json().catch(() => ({}));
    // The shared sign-in rules (@flowhrms/validation signInSchema): a valid
    // email, and any non-empty password — never the new-password rules, so
    // an older password still signs in.
    const parsed = signInSchema.safeParse(body);
    if (!parsed.success) {
      console.log("❌ Missing or malformed email or password — returning 400");
      return NextResponse.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Email and password are required.",
          fieldErrors: fieldErrors(parsed.error),
        },
        { status: 400 }
      );
    }
    const { email, password } = parsed.data;

    // Per account as well as per address: the address can be made up, the
    // account being guessed at can't (lib/security/rate-limiter.ts).
    const accountLimit = await checkRateLimit(req, {
      action: "auth:sign-in:account",
      identifier: email,
      maxRequests: 10,
      windowSeconds: 15 * 60,
    });
    if (!accountLimit.allowed) {
      return rateLimitResponse(accountLimit);
    }

    // Try Supabase Auth if credentials configured (with timeout to avoid 408s)
    console.log("\n🔌 Step 1: Attempting Supabase Auth...");

    const supabase = await createSupabaseServerClient();
    console.log(`   Supabase client created: ${supabase ? "✅ yes" : "⚠️  null (keys missing)"}`);

    if (supabase) {
      try {
        console.log("   ⏳ Calling supabase.auth.signInWithPassword (5s timeout)...");
        const authPromise = supabase.auth.signInWithPassword({
          email,
          password,
        });
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Supabase auth timeout")), 5000)
        );
        const { data, error } = await Promise.race([authPromise, timeoutPromise]) as Awaited<typeof authPromise>;

        const elapsed = Date.now() - startTime;
        console.log(`   ⏱️  Supabase responded in ${elapsed}ms`);

        if (error) {
          console.log(`   ⚠️  Supabase auth error: ${error.message}`);
          return NextResponse.json(
            { ok: false, error: "Invalid work email or password." },
            { status: 401 }
          );
        } else if (data.user) {
          console.log("   ✅ Supabase auth SUCCESS");

          let realProfile: SignInProfile | null = null;
          try {
            const db = getDb();
            // Authoritative lookup: immutable Supabase Auth user ID only.
            // Email matching does NOT prove entitlement to claim an HRMS account.
            // Unlinked invited users must accept their single-use expiring invitation link.
            const dbUser = await db.user.findUnique({
              where: { authUserId: data.user.id },
              include: {
                memberships: {
                  include: { tenant: true, role: true },
                  orderBy: { updatedAt: "desc" },
                },
              },
            });

            if (!dbUser || dbUser.status !== "ACTIVE") {
              return NextResponse.json(
                {
                  ok: false,
                  code: "ACCOUNT_NOT_PROVISIONED",
                  error:
                    "Account is not provisioned or active in any workspace. If you received an invitation, please accept your invitation link first.",
                },
                { status: 403 }
              );
            }

            // Only a membership that can actually be used: never fall back to
            // an invited, deactivated or suspended one, or a closed company.
            const activeMembership = dbUser.memberships?.find(
              (m) => m.status === "ACTIVE" && m.tenant?.status === "ACTIVE",
            );

            if (!activeMembership?.tenant) {
              return NextResponse.json(
                { ok: false, error: "No active workspace membership found for this account." },
                { status: 403 }
              );
            }

            const isOwner =
              activeMembership.role?.key === "OWNER" ||
              activeMembership.role?.key === "ADMIN" ||
              activeMembership.role?.key === "SUPER_ADMIN";

            let photoUrl: string | null = null;
            try {
              // A short-lived link, never the stored path itself (lib/media/urls.ts).
              photoUrl = await mediaUrl(activeMembership.photoPath);
            } catch (photoErr) {
              console.warn("Could not resolve photoUrl on sign in:", photoErr);
            }

            realProfile = {
              id: dbUser?.id || data.user.id,
              email: dbUser?.email || data.user.email,
              name: dbUser?.displayName || data.user.user_metadata?.name || (isOwner ? "Admin" : email.split("@")[0]),
              role: activeMembership.role?.name || (isOwner ? "Owner" : "Employee"),
              employeeCode: activeMembership.employeeCode || (isOwner ? "ADM-001" : "EMP-001"),
              photoUrl,
              photoPath: activeMembership.photoPath || null,
              tenant: {
                id: activeMembership.tenant.id,
                name: activeMembership.tenant.name,
                code: activeMembership.tenant.slug?.toUpperCase() || "DEMO",
              },
            };
          } catch (e) {
            console.warn("Could not query DB tenant on sign in:", e);
          }

          if (!realProfile?.tenant) {
            return NextResponse.json(
              { ok: false, error: "Workspace membership could not be resolved." },
              { status: 403 }
            );
          }

          return NextResponse.json({
            ok: true,
            user: realProfile,
            // The app keeps this session itself and sends it as a Bearer
            // token, so the refresh token lets it stay signed in past the
            // access token's hour.
            session: {
              accessToken: data.session?.access_token,
              refreshToken: data.session?.refresh_token,
              expiresAt: data.session?.expires_at,
            },
            tenant: realProfile.tenant,
          });
        }
      } catch (err) {
        const elapsed = Date.now() - startTime;
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`   ⏱️  Supabase failed after ${elapsed}ms: ${msg}`);
      }
    }

    const elapsed = Date.now() - startTime;
    console.log(`   ❌ Authentication failed — returning 401 (${elapsed}ms)`);
    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
    return NextResponse.json(
      { ok: false, error: "Invalid work email or password." },
      { status: 401 }
    );
  } catch (err: unknown) {
    const elapsed = Date.now() - startTime;
    console.error(`[MOBILE_SIGN_IN] Uncaught error after ${elapsed}ms:`, err);
    return NextResponse.json(
      { ok: false, error: "Sign-in failed. Please try again." },
      { status: 500 },
    );
  }
}
