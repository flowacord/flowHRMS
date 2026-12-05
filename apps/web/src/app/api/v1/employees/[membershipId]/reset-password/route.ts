import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";
import { createAdminResetLink } from "@/lib/auth/password-reset";
import { logFailure } from "@/lib/security/log-failure";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * POST /api/v1/employees/[membershipId]/reset-password
 *
 * "Reset password" on the phone app's employee card: the website's admin
 * reset link (lib/auth/password-reset.ts createAdminResetLink), behind the
 * same Employees module + employees.manage gate and the same single refusal
 * rule (resetPasswordRefusal: rank across every company, the Show button's
 * rule because the wa.me address carries the number, never yourself).
 *
 * Returns the WhatsApp address to open — the only place it leaves — and
 * whether the link was also emailed. Audited there as
 * "user.password_reset_link_created", without the link or the number.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ membershipId: string }> },
) {
  const { membershipId } = await params;
  const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: "employees.manage" });
  if (!auth.ok) return apiAuthError(auth);
  if (!isUuid(membershipId)) return json({ ok: false, error: "That employee is no longer available." }, 400);

  const limit = await checkRateLimit(req, {
    action: "password-reset-link",
    identifier: auth.user.id,
    maxRequests: 10,
    windowSeconds: 60,
  });
  if (!limit.allowed) {
    const res = rateLimitResponse(limit);
    res.headers.set("Cache-Control", "no-store");
    return res;
  }

  try {
    const result = await createAdminResetLink(auth.session, membershipId);
    if (!result.ok) return json({ ok: false, error: result.error }, 403);
    return json({ ok: true, whatsappUrl: result.whatsappUrl, emailed: result.emailed });
  } catch (err) {
    logFailure("[api/v1/employees reset-password]", err);
    return json({ ok: false, error: "We couldn't make the reset link. Try again." }, 500);
  }
}
