import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";
import { revealMobile } from "@/lib/users/mobile-reveal";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  screen: z.enum(["employee", "account", "platform"]),
  /** Platform screen only: the company whose page the button is on. */
  tenantId: z.string().uuid().optional(),
});

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * POST /api/v1/users/[userId]/mobile/reveal   body { screen }
 *
 * The only endpoint that returns a full mobile number. The web (cookie) and
 * the phone app (bearer token) both call it. Who may see it is decided on
 * the server from the session (lib/users/mobile-reveal.ts); the client
 * sends only which screen the button was on, for the audit event.
 *
 * Company: employee and account calls name it with the x-tenant-id header
 * (the web page sends the company it is showing, as the phone app does).
 * The platform screen needs no company membership: a platform admin names
 * the company in the body, and the audit goes to that company's log.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const { userId } = await params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!isUuid(userId) || !parsed.success) {
    return json({ ok: false, error: "Bad request." }, 400);
  }

  const platform = parsed.data.screen === "platform";
  const auth = await resolveApiAuth(
    req,
    platform ? { requireTenant: false, allowPaused: true, allowConsentPending: true } : undefined,
  );
  if (!auth.ok) return apiAuthError(auth);

  const limit = await checkRateLimit(req, {
    action: "mobile-reveal",
    identifier: auth.user.id,
    maxRequests: 30,
    windowSeconds: 60,
  });
  if (!limit.allowed) {
    const res = rateLimitResponse(limit);
    res.headers.set("Cache-Control", "no-store");
    return res;
  }

  const result = await revealMobile(auth.session, userId, parsed.data.screen, {
    tenantId: parsed.data.tenantId,
    user: auth.user,
  });
  if (!result.ok) return json({ ok: false, error: result.error }, 403);
  return json({ ok: true, phone: result.phone });
}
