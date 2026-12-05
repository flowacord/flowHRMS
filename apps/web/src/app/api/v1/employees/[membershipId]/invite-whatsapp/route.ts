import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";
import { sendInviteOnWhatsApp } from "@/lib/invites/whatsapp-service";
import { logFailure } from "@/lib/security/log-failure";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * POST /api/v1/employees/[membershipId]/invite-whatsapp
 *
 * "Send invitation on WhatsApp" on the phone app's employee card: the
 * website's sendInviteOnWhatsAppAction (lib/invites/whatsapp-service.ts),
 * behind the same Employees module + employees.manage gate and the same
 * rules. For someone still INVITED with no email; it makes a fresh link (the
 * old one stops working) and returns the wa.me address to open. The address
 * carries the number, so it is only given to a viewer who may see it.
 * Audited there without the number or the link.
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
    action: "invite-whatsapp",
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
    const result = await sendInviteOnWhatsApp(auth.session, membershipId);
    if (!result.ok) return json({ ok: false, error: result.error }, result.status);
    return json({ ok: true, whatsappUrl: result.url });
  } catch (err) {
    logFailure("[api/v1/employees invite-whatsapp]", err);
    return json({ ok: false, error: "We couldn't make the invitation. Try again." }, 500);
  }
}
