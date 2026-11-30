/**
 * The rules that stop a company paying twice for the same thing. Pure, so
 * checkout, settlement and the tests all apply exactly the same ones.
 *
 * Three layers, from the first click to the money arriving:
 *
 * 1. Starting checkout again — a double click, a second tab, a retry after
 *    a timeout — reuses the order already open for the same plan, cycle,
 *    amount and buyer instead of making a new one. Razorpay takes payment
 *    for an order once, so one open order means one payment.
 * 2. Checkout is refused for a few minutes after a payment lands, so a
 *    customer who paid and did not see it yet is not invited to pay again.
 * 3. If two different orders are paid anyway (two orders made far enough
 *    apart), the second is not used to extend the plan a second time: it is
 *    held as a duplicate for Flowacord to refund (activate.ts).
 *
 * Reporting the same payment twice (Checkout and the webhook, in either
 * order) is handled separately by locking the payment row in activate.ts.
 */

/** An open order younger than this is reused instead of making another. */
export const ORDER_REUSE_MINUTES = 30;
/** No new checkout this soon after a payment for the company landed. */
export const RECENT_PAYMENT_MINUTES = 10;
/** A second paid order for the same plan within this window is a duplicate. */
export const DUPLICATE_WINDOW_MINUTES = 30;

const MINUTE = 60 * 1000;

export interface OrderLike {
  id: string;
  razorpayOrderId: string;
  status: string;
  planKey: string;
  cycle: string;
  totalPaise: number;
  buyer: unknown;
  createdAt: Date;
  paidAt: Date | null;
  invoiceNumber?: string | null;
  /** The coupon on the order; missing or null means none. */
  couponCode?: string | null;
}

/** JSON with sorted keys, so two equal buyers compare equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sameBuyer(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}

/**
 * Layer 1: the newest open order for exactly this purchase, if recent. The
 * coupon is part of the purchase: an order opened with a code is never
 * reused for a checkout without it, or with another code.
 */
export function reusableOrder<T extends OrderLike>(
  orders: T[],
  want: { planKey: string; cycle: string; totalPaise: number; buyer: unknown; couponCode?: string | null },
  now: Date,
): T | null {
  const since = now.getTime() - ORDER_REUSE_MINUTES * MINUTE;
  return (
    orders
      .filter(
        (o) =>
          o.status === "CREATED" &&
          o.createdAt.getTime() >= since &&
          o.planKey === want.planKey &&
          o.cycle === want.cycle &&
          o.totalPaise === want.totalPaise &&
          (o.couponCode ?? null) === (want.couponCode ?? null) &&
          sameBuyer(o.buyer, want.buyer),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
  );
}

/** Layer 2: a payment for the company that landed moments ago. */
export function recentlyPaid<T extends OrderLike>(orders: T[], now: Date): T | null {
  const since = now.getTime() - RECENT_PAYMENT_MINUTES * MINUTE;
  return orders.find((o) => o.status === "PAID" && o.paidAt && o.paidAt.getTime() >= since) ?? null;
}

/**
 * Layer 3: another order for the same plan and cycle, already paid within
 * the window — so paying `order` now would be paying twice.
 */
export function duplicatePaymentOf<T extends OrderLike>(order: OrderLike, others: T[], now: Date): T | null {
  const since = now.getTime() - DUPLICATE_WINDOW_MINUTES * MINUTE;
  return (
    others.find(
      (o) =>
        o.id !== order.id &&
        o.status === "PAID" &&
        o.paidAt !== null &&
        o.paidAt.getTime() >= since &&
        o.planKey === order.planKey &&
        o.cycle === order.cycle,
    ) ?? null
  );
}

/** What is recorded on a duplicate, for support and the refund. */
export function duplicateReason(original: OrderLike): string {
  const ref = original.invoiceNumber ?? original.razorpayOrderId;
  return `Duplicate of ${ref}, already paid for the same plan. Not applied to the plan; refund due.`;
}
