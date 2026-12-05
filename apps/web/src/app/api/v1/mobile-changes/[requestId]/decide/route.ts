import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";
import { ALREADY_DECIDED, MOBILE_CHANGE_OWN, MOBILE_CHANGE_RAISER } from "@/lib/authz/approvals";
import { logFailure } from "@/lib/security/log-failure";
import { MOBILE_CHANGE_PERMISSION, MOBILE_CHANGE_TAKEN } from "@/lib/users/mobile-change/policy";
import {
  decideMobileChange,
  MOBILE_CHANGE_CANT_DECIDE,
  MOBILE_CHANGE_COMPANY_DECIDES,
  MOBILE_CHANGE_GONE,
} from "@/lib/users/mobile-change/service";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

const bodySchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  note: z.string().max(2000).optional(),
});

const REFUSED = new Set<string>([
  MOBILE_CHANGE_CANT_DECIDE,
  MOBILE_CHANGE_COMPANY_DECIDES,
  MOBILE_CHANGE_OWN,
  MOBILE_CHANGE_RAISER,
]);

function decideStatus(error: string): number {
  if (REFUSED.has(error)) return 403;
  if (error === MOBILE_CHANGE_GONE) return 404;
  if (error === ALREADY_DECIDED || error === MOBILE_CHANGE_TAKEN) return 409;
  return 400;
}

/**
 * POST /api/v1/mobile-changes/[requestId]/decide   body { decision, note? }
 *
 * Approve or reject one number change from the phone app's "Number changes"
 * screen. Always this company's vote — the company the bearer token's
 * session is in (x-tenant-id) — decided as someone in it: never as
 * Flowacord, whose items are decided on the website's platform page. Every
 * rule is decideMobileChange's (the same as the website's server action).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ requestId: string }> },
) {
  const { requestId } = await params;
  const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: MOBILE_CHANGE_PERMISSION });
  if (!auth.ok) return apiAuthError(auth);

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!isUuid(requestId) || !parsed.success) {
    return json({ ok: false, error: "That decision could not be read. Try again." }, 400);
  }

  try {
    const result = await decideMobileChange(
      { session: auth.session, platformAdmin: null },
      {
        requestId,
        tenantId: auth.session.tenant.id,
        decision: parsed.data.decision,
        note: parsed.data.note,
      },
    );
    if (!result.ok) return json({ ok: false, error: result.error }, decideStatus(result.error));
    const message =
      parsed.data.decision === "REJECTED"
        ? "Rejected. The number stays the same."
        : result.final
          ? "Approved. The number is changed."
          : "Approved. It is waiting for their other company to approve too.";
    return json({ ok: true, final: result.final, message });
  } catch (err) {
    logFailure("[api/v1/mobile-changes decide]", err);
    return json({ ok: false, error: "We couldn't save the decision. Try again." }, 500);
  }
}
