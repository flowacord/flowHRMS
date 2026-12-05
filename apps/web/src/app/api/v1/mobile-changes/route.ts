import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { maskPhonesInText } from "@/lib/audit/mask-phones";
import { logFailure } from "@/lib/security/log-failure";
import { listDecidableMobileChanges } from "@/lib/users/mobile-change/pending";
import { raiseMobileChange } from "@/lib/users/mobile-change/service";
import {
  MOBILE_CHANGE_NOT_ALLOWED,
  MOBILE_CHANGE_OPEN,
  MOBILE_CHANGE_PERMISSION,
  MOBILE_CHANGE_TAKEN,
  MOBILE_CHANGE_TOO_MANY,
} from "@/lib/users/mobile-change/policy";

export const dynamic = "force-dynamic";

/**
 * Number-change requests for the phone app (spec 2026-12-05-mobile-number §6).
 * Thin: who is asking comes from the bearer token (resolveApiAuth), every
 * rule from lib/users/mobile-change/* — the same code the website's server
 * actions call. Only masked numbers ever leave here.
 */

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * GET /api/v1/mobile-changes — the "Number changes" screen: this company's
 * requests the person may decide right now (listDecidableMobileChanges),
 * old → new masked, the reason with any number in it masked.
 */
export async function GET(req: NextRequest) {
  const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: MOBILE_CHANGE_PERMISSION });
  if (!auth.ok) return apiAuthError(auth);

  try {
    const items = await listDecidableMobileChanges(auth.session);
    return json({
      ok: true,
      data: items.map((item) => ({
        requestId: item.requestId,
        displayName: item.displayName,
        oldPhone: item.oldPhone,
        newPhone: item.newPhone,
        // Already masked by the list; masked again here so nothing typed into
        // a reason can ever reach the phone in full.
        reason: maskPhonesInText(item.reason),
        requestedByName: item.requestedByName,
        createdAt: item.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    logFailure("[api/v1/mobile-changes GET]", err);
    return json({ ok: false, error: "We couldn't load the number changes. Try again." }, 500);
  }
}

const raiseSchema = z.object({
  targetUserId: z.string().uuid(),
  newPhone: z.string().max(40),
  reason: z.string().max(2000),
});

/** Refusal words → status, so the app can tell "not yours to ask" from "fix the form". */
function raiseStatus(error: string): number {
  if (error === MOBILE_CHANGE_NOT_ALLOWED) return 403;
  if (error === MOBILE_CHANGE_TAKEN || error === MOBILE_CHANGE_OPEN) return 409;
  if (error === MOBILE_CHANGE_TOO_MANY) return 429;
  return 400;
}

/**
 * POST /api/v1/mobile-changes   body { targetUserId, newPhone, reason }
 *
 * "Request number change": for yourself (profile) or for someone you are
 * above (employee card). Anyone signed in may ask; raiseMobileChange decides
 * whether this person may ask for that one, and applies the rate limit
 * (10 an hour per person asking, shared with the website).
 */
export async function POST(req: NextRequest) {
  const auth = await resolveApiAuth(req);
  if (!auth.ok) return apiAuthError(auth);

  const parsed = raiseSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ ok: false, error: "That request could not be read. Try again." }, 400);

  try {
    const result = await raiseMobileChange(auth.session, parsed.data);
    if (!result.ok) return json({ ok: false, error: result.error }, raiseStatus(result.error));
    return json({
      ok: true,
      requestId: result.requestId,
      message: "Number change requested. The number stays the same until it is approved.",
    });
  } catch (err) {
    logFailure("[api/v1/mobile-changes POST]", err);
    return json({ ok: false, error: "We couldn't send the request. Try again." }, 500);
  }
}
