import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { CouponRecheck } from "./coupon-store";
import type { Buyer } from "./invoice";
import { recentlyPaid, reusableOrder, ORDER_REUSE_MINUTES, RECENT_PAYMENT_MINUTES } from "./idempotency";
import type { quote } from "./pricing";

type Tx = Prisma.TransactionClient;
type Quote = ReturnType<typeof quote>;

/** Enough orders in an hour for any honest retry; not enough to spam Razorpay. */
export const MAX_ORDERS_PER_HOUR = 10;

export type OpenOrderResult =
  | { kind: "created"; orderId: string }
  | { kind: "reused"; orderId: string }
  | { kind: "recently_paid" }
  | { kind: "rate_limited" }
  | { kind: "refused"; refusal: CouponRecheck };

/**
 * Open the Razorpay order for a checkout — or hand back the one already
 * open for exactly this purchase (lib/billing/idempotency.ts).
 *
 * Runs inside the caller's transaction and starts by taking a lock held
 * for the company until it ends, so two checkouts started at the same
 * moment (a double click, two tabs) are decided one after the other: the
 * second finds the first one's order and reuses it. `createOrder` is
 * Razorpay's (lib/billing/razorpay.ts); tests pass a stand-in.
 *
 * A coupon is checked again here, under that lock, before any order is
 * reused or made — so two clicks can't both get past "once per company",
 * and a code switched off since Apply is refused (`kind: "refused"`, no
 * order, no row; `refusal` says whether the code or only its price changed). `stillUsable` gets the id of the order this purchase
 * would reuse, so pressing Pay again for the same purchase isn't counted
 * as a second use (coupon-store.ts, recheckCouponUnderLock).
 */
export async function openCheckoutOrderTx(
  tx: Tx,
  input: {
    tenant: { id: string; name: string; slug: string };
    plan: { id: string; key: string; name: string };
    quote: Quote;
    buyer: Buyer;
    createdById: string;
    now: Date;
    /** The coupon on this purchase; `quote` already includes its discount. */
    coupon: {
      id: string;
      code: string;
      /** Why the code can't be used now, else null. */
      stillUsable: (ignoreOrderIds: string[]) => Promise<CouponRecheck | null>;
    } | null;
  },
  createOrder: (order: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
  }) => Promise<{ id: string }>,
): Promise<OpenOrderResult> {
  const { tenant, plan, quote: q, buyer, now, coupon } = input;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing-checkout:${tenant.id}`}))`;

  const since = (minutes: number) => new Date(now.getTime() - minutes * 60 * 1000);
  const recent = await tx.billingPayment.findMany({
    where: {
      tenantId: tenant.id,
      OR: [
        { createdAt: { gte: since(Math.max(ORDER_REUSE_MINUTES, 60)) } },
        { paidAt: { gte: since(RECENT_PAYMENT_MINUTES) } },
      ],
    },
    orderBy: { createdAt: "desc" },
  });

  if (recentlyPaid(recent, now)) return { kind: "recently_paid" };

  const open = reusableOrder(
    recent,
    { planKey: plan.key, cycle: q.cycle, totalPaise: q.totalPaise, buyer, couponCode: coupon?.code ?? null },
    now,
  );
  if (coupon) {
    const refusal = await coupon.stillUsable(open ? [open.id] : []);
    if (refusal) return { kind: "refused", refusal };
  }
  if (open) return { kind: "reused", orderId: open.razorpayOrderId };

  if (recent.filter((o) => o.createdAt >= since(60)).length >= MAX_ORDERS_PER_HOUR) {
    return { kind: "rate_limited" };
  }

  const order = await createOrder({
    amountPaise: q.totalPaise,
    receipt: `fh_${tenant.slug}_${now.getTime()}`,
    notes: { tenantId: tenant.id, plan: plan.key, cycle: q.cycle, employees: String(q.employees) },
  });

  await tx.billingPayment.create({
    data: {
      tenantId: tenant.id,
      tenantName: tenant.name,
      planId: plan.id,
      planKey: plan.key,
      planName: plan.name,
      cycle: q.cycle,
      months: q.months,
      employees: q.employees,
      baseRupees: q.baseRupees,
      includedEmployees: q.includedEmployees,
      extraEmployees: q.extraEmployees,
      extraRateRupees: q.extraRateRupees,
      subtotalPaise: q.subtotalPaise,
      cgstPaise: q.cgstPaise,
      sgstPaise: q.sgstPaise,
      igstPaise: q.igstPaise,
      totalPaise: q.totalPaise,
      couponId: coupon?.id ?? null,
      couponCode: coupon?.code ?? null,
      discountPaise: q.discountPaise,
      // Only with a coupon: rows without one are written as before coupons.
      grossPaise: coupon ? q.grossPaise : null,
      razorpayOrderId: order.id,
      buyer: buyer as unknown as object,
      createdById: input.createdById,
      createdAt: now,
    },
  });
  await tx.auditEvent.create({
    data: {
      tenantId: tenant.id,
      actorUserId: input.createdById,
      action: "billing.checkout_started",
      entityType: "billing_payment",
      entityId: order.id,
      after: {
        plan: plan.key,
        cycle: q.cycle,
        employees: q.employees,
        extraEmployees: q.extraEmployees,
        totalPaise: q.totalPaise,
        couponCode: coupon?.code ?? null,
        discountPaise: q.discountPaise,
      },
    },
  });
  return { kind: "created", orderId: order.id };
}
