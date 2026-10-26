import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError, type ApiAuthResult } from "@/lib/auth/api-auth";
import { canManageBilling } from "@/lib/billing/policy";
import type { InvoiceDoc } from "@/lib/billing/invoice";

export const dynamic = "force-dynamic";

/**
 * Who may see the plan, prices and invoices, and pay: exactly the web's
 * /subscription rule (lib/billing/policy.ts canManageBilling). Paused
 * companies are let in — paying is how they unpause.
 */
async function billingAuth(req: NextRequest): Promise<ApiAuthResult> {
  const auth = await resolveApiAuth(req, { allowPaused: true });
  if (!auth.ok) return auth;
  if (!canManageBilling(auth.session)) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      error: "Only the company owner and admins can see billing.",
    };
  }
  return auth;
}

/**
 * Mobile Subscription & Billing API (GET & POST /api/v1/billing)
 * Strictly authenticated and scoped to the active tenant workspace.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await billingAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const tenantId = auth.session.tenant.id;

    const [tenant, activeSeats, payments] = await Promise.all([
      db.tenant.findUnique({
        where: { id: tenantId },
        include: { billingPlan: true },
      }),
      db.tenantMembership.count({
        where: { tenantId, status: "ACTIVE" },
      }),
      db.billingPayment.findMany({
        where: { tenantId },
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
    ]);

    if (!tenant) {
      return NextResponse.json({ ok: false, error: "Tenant not found." }, { status: 404 });
    }

    const now = new Date();
    const trialDaysLeft = tenant.trialEndsAt
      ? Math.max(0, Math.ceil((tenant.trialEndsAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
      : 0;

    const endDate = tenant.paidUntil || tenant.trialEndsAt || new Date(now.getTime() + 30 * 86400000);
    const endDateStr = endDate.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });

    const invoices = payments.map((p) => {
      const inv = (p.invoice as unknown as (Partial<InvoiceDoc> & { planName?: string }) | null) || {};
      const totalPaise = Number(p.totalPaise || 0);
      // Figures from the issued invoice when there is one; totalPaise
      // already includes GST.
      const taxPaise = Number(inv.cgstPaise ?? 0) + Number(inv.sgstPaise ?? 0) + Number(inv.igstPaise ?? 0);
      const subtotalPaise = inv.subtotalPaise != null ? Number(inv.subtotalPaise) : totalPaise - taxPaise;
      return {
        id: p.id,
        date: p.createdAt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
        planName: inv.planName || tenant.billingPlan?.name || "Subscription",
        amount: subtotalPaise / 100,
        gst: taxPaise / 100,
        total: totalPaise / 100,
        status: p.status,
        downloadUrl: `/api/v1/billing/invoices/${p.id}.pdf`,
      };
    });

    return NextResponse.json({
      ok: true,
      data: {
        currentPlan: tenant.plan === "PAID" ? (tenant.billingPlan?.name || "Pro Plan") : "Pro Trial",
        planType: tenant.plan,
        trialDaysLeft,
        endDateStr,
        activeSeats,
        maxSeats: (tenant.billingPlan as { seatLimit?: number } | null)?.seatLimit || 50,
        plans: [
          {
            key: "STARTER",
            name: "Starter",
            monthlyPrice: 999,
            annualPrice: 9990,
            seatLimit: 15,
            features: ["GPS Geofenced Punch", "Leave & Holidays", "Mobile ID Cards"],
          },
          {
            key: "GROWTH",
            name: "Growth",
            popular: true,
            monthlyPrice: 2499,
            annualPrice: 24990,
            seatLimit: 50,
            features: [
              "Everything in Starter",
              "Statutory Payroll Automation",
              "Field Task Proof Verification",
              "WhatsApp Pulse Notifications",
            ],
          },
          {
            key: "ENTERPRISE",
            name: "Enterprise",
            monthlyPrice: 5999,
            annualPrice: 59990,
            seatLimit: 250,
            features: [
              "Everything in Growth",
              "Custom Geofences & Clusters",
              "Dedicated Account Manager",
              "Priority Support SLA",
            ],
          },
        ],
        invoices: invoices.length > 0 ? invoices : [
          {
            id: `ACT-${tenant.slug.toUpperCase()}`,
            date: tenant.createdAt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
            planName: "Pro Trial Activation (30 Days)",
            amount: 0,
            gst: 0,
            total: 0,
            status: "PAID",
            downloadUrl: `/api/v1/billing/invoices/ACT-${tenant.slug}.pdf`,
          },
        ],
      },
    });
  } catch (err) {
    console.error("[api/v1/billing GET]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load billing details. Try again." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await billingAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const body = await req.json().catch(() => ({}));
    const { planKey, cadence, paymentMethod } = body;

    return NextResponse.json({
      ok: true,
      message: `Order for ${planKey || "Growth"} plan (${cadence || "Annual"}) initiated via ${paymentMethod || "UPI"}.`,
      orderId: `order_${Date.now()}`,
      amount: cadence === "yearly" ? 24990 : 2499,
      gstAmount: cadence === "yearly" ? 4498.2 : 449.82,
      currency: "INR",
    });
  } catch (err) {
    console.error("[api/v1/billing POST]", err);
    return NextResponse.json({ ok: false, error: "Checkout failed. Try again." }, { status: 500 });
  }
}
