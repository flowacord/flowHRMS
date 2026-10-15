import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * Mobile Subscription & Billing API (GET & POST /api/v1/billing)
 * Strictly authenticated and scoped to the active tenant workspace.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const tenantId = auth.membership.tenantId;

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
      const inv = (p.invoice as any) || {};
      return {
        id: p.id,
        date: p.createdAt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
        planName: inv.planName || tenant.billingPlan?.name || "Subscription",
        amount: Number(p.totalPaise || (p as any).amount || 0) / 100,
        gst: (Number(p.totalPaise || (p as any).amount || 0) * 0.18) / 100,
        total: (Number(p.totalPaise || (p as any).amount || 0) * 1.18) / 100,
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
        maxSeats: (tenant.billingPlan as any)?.seatLimit || 50,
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
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load billing details";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const isPrivileged =
      auth.isOwner ||
      auth.membership.permissions.has("settings.manage") ||
      ["ADMIN", "SUPER_ADMIN"].includes(auth.role.key);

    if (!isPrivileged) {
      return NextResponse.json(
        { ok: false, error: "Access denied. Only company administrators can manage subscriptions." },
        { status: 403 }
      );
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
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Checkout failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
