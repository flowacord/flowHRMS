"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/authz/guard";
import { getDb } from "@/lib/db";
import { settlePayment } from "./activate";
import { openCheckoutOrderTx } from "./checkout";
import { findUsableCoupon, recheckCouponUnderLock } from "./coupon-store";
import { couponTriesUsedUp, noteFailedCouponTry, TOO_MANY_COUPON_TRIES } from "./coupon-tries";
import { couponTerms, type CouponTerms } from "./coupons";
import type { Buyer } from "./invoice";
import { buyerSchema, canManageBilling, type BuyerInput } from "./policy";
import { MAX_ORDER_PAISE, priceChangedMessage, quote, type Cycle } from "./pricing";
import { createOrder, RazorpayError, razorpayKeys } from "./razorpay";
import { sellerGaps } from "./seller";
import { checkoutSignatureValid } from "./signature";
import { activeEmployeeCount, loadSeller } from "./store";

/**
 * Paying for FlowHRMS from inside the app (/subscription). The server
 * decides every number: the browser says which plan and cycle, never the
 * price, the employee count or the tax.
 */

export interface CheckoutOptions {
  key: string;
  orderId: string;
  amount: number;
  currency: "INR";
  name: string;
  description: string;
  prefill: { name: string; email: string };
}

/**
 * A refusal says what the page should do besides showing `error`:
 * - `priceChanged`: the total is now more than the customer saw (an employee
 *   added, a plan's price or the coupon's terms changed). The page reloads
 *   its figures and, with a coupon, takes `coupon`'s fresh terms, so it shows
 *   the new price and the next Pay goes through.
 * - `couponRefused`: the code itself can't be used now; take it off.
 * Any other refusal (Razorpay unreachable, too many tries, ...) leaves the
 * coupon on: pressing Pay again later can still use it.
 */
export type StartCheckoutResult =
  | { ok: true; checkout: CheckoutOptions }
  | {
      ok: false;
      error: string;
      field?: string;
      priceChanged?: true;
      coupon?: CouponTerms;
      couponRefused?: true;
    };

const startSchema = z.object({
  planKey: z.string().min(1).max(60),
  cycle: z.enum(["MONTHLY", "ANNUAL"]),
  couponCode: z.string().max(60).nullish(),
  quotedTotalPaise: z.number().int().nonnegative(),
});

export type CheckCouponResult = { ok: true; coupon: CouponTerms } | { ok: false; error: string };

/**
 * The Apply button: can this company use this code? Only the coupon's
 * terms go back to the browser, to show the discount. Paying checks the
 * code again on the server (startCheckoutAction); this is the courtesy.
 * Failed look-ups here and on Pay count towards one limit (coupon-tries.ts).
 */
export async function checkCouponAction(input: { code: string }): Promise<CheckCouponResult> {
  const session = await requireSession({ allowPaused: true });
  if (!canManageBilling(session)) {
    return { ok: false, error: "Only the company's owner or an admin can pay." };
  }
  if (couponTriesUsedUp(session.tenant.id)) return { ok: false, error: TOO_MANY_COUPON_TRIES };
  const code = typeof input?.code === "string" ? input.code.slice(0, 60) : "";
  // Only paid orders count here: an order opened and not paid never blocks Apply.
  const found = await findUsableCoupon(getDb(), code, session.tenant.id, new Date(), { countOpenOrders: false });
  if (!found.ok) {
    noteFailedCouponTry(session.tenant.id);
    return { ok: false, error: found.error };
  }
  return { ok: true, coupon: couponTerms(found.coupon) };
}

export async function startCheckoutAction(input: {
  planKey: string;
  cycle: Cycle;
  buyer: BuyerInput;
  /** The code the customer applied, if any. Checked again here. */
  couponCode?: string | null;
  /** The total the customer was shown. The order is never for more. */
  quotedTotalPaise: number;
}): Promise<StartCheckoutResult> {
  const session = await requireSession({ allowPaused: true });
  if (!canManageBilling(session)) {
    return { ok: false, error: "Only the company's owner or an admin can pay." };
  }
  const choice = startSchema.safeParse(input);
  if (!choice.success) return { ok: false, error: "Choose a plan and how often to pay." };
  const parsedBuyer = buyerSchema.safeParse(input.buyer);
  if (!parsedBuyer.success) {
    const issue = parsedBuyer.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the billing details.", field: String(issue?.path[0] ?? "") };
  }

  const keys = razorpayKeys();
  const seller = await loadSeller();
  if (!keys || sellerGaps(seller).length > 0) {
    return {
      ok: false,
      error: "Online payment opens shortly. To pay today, write to help@flowacord.com or call +91 89088 88880.",
    };
  }

  const db = getDb();
  const plan = await db.billingPlan.findUnique({ where: { key: choice.data.planKey } });
  if (!plan || !plan.active) return { ok: false, error: "That plan isn't offered any more. Choose another." };

  const now = new Date();
  const tenantId = session.tenant.id;
  const couponCode = choice.data.couponCode?.trim() || null;
  // Pay with a code shares Apply's limit on failed look-ups, so Pay can't be
  // used to guess codes either (coupon-tries.ts). Being over the limit isn't
  // the code's fault: no `couponRefused`, the page keeps the coupon.
  if (couponCode && couponTriesUsedUp(tenantId)) return { ok: false, error: TOO_MANY_COUPON_TRIES };
  // A first look at the code, for its terms; it is checked again, under
  // the company's checkout lock, before any order is made (checkout.ts).
  const applied = couponCode ? await findUsableCoupon(db, couponCode, tenantId, now, { countOpenOrders: false }) : null;
  if (applied && !applied.ok) {
    noteFailedCouponTry(tenantId);
    return { ok: false, error: applied.error, couponRefused: true };
  }
  const coupon = applied?.coupon ?? null;

  const employees = await activeEmployeeCount(tenantId);
  const b = parsedBuyer.data;
  const priceFor = (terms: CouponTerms | null) =>
    quote({ plan, cycle: choice.data.cycle, employees, sellerState: seller.state, buyerState: b.state, coupon: terms });
  const q = priceFor(coupon);
  if (q.totalPaise > MAX_ORDER_PAISE) {
    return { ok: false, error: "This is above what we take online. Write to help@flowacord.com and we'll invoice you directly." };
  }
  // Never charge more than the customer saw (employees added, a plan's
  // price changed, a coupon's terms changed since the page was loaded).
  if (q.totalPaise > choice.data.quotedTotalPaise) {
    return {
      ok: false,
      error: priceChangedMessage(q.totalPaise),
      priceChanged: true,
      ...(coupon ? { coupon: couponTerms(coupon) } : {}),
    };
  }

  const buyer: Buyer = {
    name: b.name,
    gstin: b.gstin,
    address: b.address,
    city: b.city,
    state: b.state,
    pincode: b.pincode,
    email: session.user.email ?? "",
  };
  // Remember the invoice details for next time.
  await db.tenant.update({
    where: { id: session.tenant.id },
    data: {
      billingName: b.name,
      billingGstin: b.gstin || null,
      billingAddress: b.address,
      billingCity: b.city,
      billingState: b.state,
      billingPincode: b.pincode,
    },
  });

  // One open order per purchase, decided under a per-company lock
  // (lib/billing/checkout.ts, lib/billing/idempotency.ts).
  let orderId: string;
  try {
    const opened = await db.$transaction(
      (tx) =>
        openCheckoutOrderTx(
          tx,
          {
            tenant: { id: tenantId, name: session.tenant.name, slug: session.tenant.slug },
            plan: { id: plan.id, key: plan.key, name: plan.name },
            quote: q,
            buyer,
            createdById: session.user.id,
            now,
            coupon: coupon && {
              id: coupon.id,
              code: coupon.code,
              // Run by openCheckoutOrderTx after it holds the company's lock.
              stillUsable: (ignoreOrderIds) =>
                recheckCouponUnderLock(tx, {
                  code: coupon.code,
                  tenantId,
                  now,
                  ignoreOrderIds,
                  quotedTotalPaise: choice.data.quotedTotalPaise,
                  totalWith: (terms) => priceFor(terms).totalPaise,
                }),
            },
          },
          createOrder,
        ),
      { timeout: 20_000, maxWait: 10_000 },
    );
    if (opened.kind === "refused") {
      const r = opened.refusal;
      return r.kind === "price_changed"
        ? { ok: false, error: r.error, priceChanged: true, coupon: r.coupon }
        : { ok: false, error: r.error, couponRefused: true };
    }
    if (opened.kind === "recently_paid") {
      return {
        ok: false,
        error: "A payment for this company arrived a few minutes ago. Refresh the page to see your plan before paying again.",
      };
    }
    if (opened.kind === "rate_limited") {
      return { ok: false, error: "Too many payment attempts in the last hour. Try again later, or write to help@flowacord.com." };
    }
    orderId = opened.orderId;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof RazorpayError ? error.message : "We couldn't reach Razorpay. Try again in a minute.",
    };
  }

  return {
    ok: true,
    checkout: {
      key: keys.keyId,
      orderId,
      amount: q.totalPaise,
      currency: "INR",
      name: seller.tradeName || "Flowacord",
      description: `FlowHRMS ${plan.name} · ${q.cycle === "ANNUAL" ? "1 year" : "1 month"} · ${q.employees} ${q.employees === 1 ? "employee" : "employees"}`,
      prefill: { name: session.user.displayName, email: session.user.email ?? "" },
    },
  };
}

export type ConfirmResult =
  | { ok: true; message: string; paymentId: string }
  | { ok: false; error: string };

const confirmSchema = z.object({
  orderId: z.string().min(1).max(60),
  paymentId: z.string().min(1).max(60),
  signature: z.string().min(1).max(200),
});

/** Checkout's success handler lands here with Razorpay's signed receipt. */
export async function confirmCheckoutAction(input: z.input<typeof confirmSchema>): Promise<ConfirmResult> {
  const session = await requireSession({ allowPaused: true });
  const parsed = confirmSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "The payment reply was incomplete." };
  const keys = razorpayKeys();
  const valid =
    keys &&
    checkoutSignatureValid({
      orderId: parsed.data.orderId,
      paymentId: parsed.data.paymentId,
      signature: parsed.data.signature,
      keySecret: keys.keySecret,
    });
  if (!valid) return { ok: false, error: "We couldn't verify this payment. If money left your account, write to help@flowacord.com." };

  const order = await getDb().billingPayment.findUnique({ where: { razorpayOrderId: parsed.data.orderId } });
  if (!order || order.tenantId !== session.tenant.id) return { ok: false, error: "We couldn't find this order." };

  const result = await settlePayment({
    orderId: parsed.data.orderId,
    razorpayPaymentId: parsed.data.paymentId,
    actorUserId: session.user.id,
  });
  if (!result.ok) return result;
  revalidatePath("/subscription");
  revalidatePath("/admin", "layout");
  const until = result.paidUntil.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: session.tenant.timezone,
  });
  return {
    ok: true,
    paymentId: result.id,
    message: `Payment received — thank you. Your plan runs until ${until}. Invoice ${result.invoiceNumber} is ready.`,
  };
}

/** Checkout reported a failed attempt. Recorded for support; nothing else changes. */
export async function reportCheckoutFailureAction(input: { orderId: string; reason: string }): Promise<void> {
  const session = await requireSession({ allowPaused: true });
  const db = getDb();
  const order = await db.billingPayment.findUnique({ where: { razorpayOrderId: String(input.orderId).slice(0, 60) } });
  if (!order || order.tenantId !== session.tenant.id || order.status !== "CREATED") return;
  await db.billingPayment.update({
    where: { id: order.id },
    data: { failureReason: String(input.reason ?? "").slice(0, 300) || "Payment failed at checkout." },
  });
}

