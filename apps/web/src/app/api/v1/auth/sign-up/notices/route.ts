import { NextResponse } from "next/server";
import { CONTROLLER } from "@/lib/consent/documents";
import { SIGN_UP_NOTICE_KEYS, appNotice } from "@/lib/consent/app-notice";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/auth/sign-up/notices — the notices a new company owner
 * accepts, in full, for the app's sign-up screen.
 *
 * Public, like the sign-up itself: these are the same texts published at
 * /privacy/notice/account_holder and /privacy/notice/customer_terms. The
 * app sends back the boxes ticked for each, as `consents` in the sign-up
 * request (lib/consent/owner.ts ownerConsentChoicesFromBody).
 */
export async function GET() {
  return NextResponse.json({
    ok: true,
    notices: SIGN_UP_NOTICE_KEYS.map(appNotice),
    links: {
      terms: `${CONTROLLER.site}/terms`,
      privacyPolicy: `${CONTROLLER.site}/privacy-policy`,
    },
  });
}
