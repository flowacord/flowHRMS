import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { canManageBilling } from "@/lib/billing/policy";
import { subscriptionStatus } from "@/lib/billing/subscription-status";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/billing — the company's subscription, as stored in the
 * database (lib/billing/subscription-status.ts).
 *
 * Plans are bought on the website only (/subscription, Razorpay); the app
 * reads this and never sells. Paused companies are let in, so the app can
 * show why access stopped. Everyone in the company sees the state; only
 * the owner and admins (canManageBilling) see the latest payment.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { allowPaused: true });
    if (!auth.ok) return apiAuthError(auth);

    const tenantId = auth.session.tenant.id;
    const manages = canManageBilling(auth.session);
    const [tenant, lastPayment] = await Promise.all([
      auth.db.tenant.findUnique({
        where: { id: tenantId },
        select: {
          plan: true,
          trialEndsAt: true,
          paidUntil: true,
          billingCycle: true,
          billingPlan: { select: { key: true, name: true } },
        },
      }),
      manages
        ? auth.db.billingPayment.findFirst({
            where: { tenantId },
            orderBy: { createdAt: "desc" },
            select: {
              status: true,
              planName: true,
              totalPaise: true,
              invoiceNumber: true,
              paidAt: true,
              failureReason: true,
            },
          })
        : Promise.resolve(null),
    ]);
    if (!tenant) return NextResponse.json({ ok: false, error: "Company not found." }, { status: 404 });

    return NextResponse.json({
      ok: true,
      data: subscriptionStatus({ tenant, lastPayment, canManageBilling: manages, now: new Date() }),
    });
  } catch (err) {
    console.error("[api/v1/billing GET]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load the plan. Try again." }, { status: 500 });
  }
}

/** Buying moved to the website; an old app build that still posts here is told so. */
export async function POST() {
  return NextResponse.json(
    { ok: false, code: "BUY_ON_WEBSITE", error: "Plans can't be bought in the app." },
    { status: 410 },
  );
}
