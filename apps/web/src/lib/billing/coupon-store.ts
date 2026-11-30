import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import {
  companyCodeRefusal,
  couponRefusal,
  couponTerms,
  normaliseCouponCode,
  type CouponRecord,
  type CouponTerms,
} from "./coupons";
import { priceChangedMessage } from "./pricing";

type Tx = Prisma.TransactionClient;

export type UsableCoupon = { ok: true; coupon: CouponRecord & { id: string } } | { ok: false; error: string };

/**
 * Can this company use this code now? Reads the coupon and how often it has
 * been used, then applies the rules in coupons.ts (couponRefusal).
 *
 * `opts` says which of the company's own orders stand in the way
 * (companyCodeRefusal): by default only paid ones — what Apply asks.
 * Checkout asks again under the company's lock with `countOpenOrders` and
 * the order it is about to reuse in `ignoreOrderIds`.
 */
export async function findUsableCoupon(
  db: PrismaClient | Tx,
  rawCode: string,
  tenantId: string,
  now: Date,
  opts: { countOpenOrders: boolean; ignoreOrderIds?: string[] } = { countOpenOrders: false },
): Promise<UsableCoupon> {
  const code = normaliseCouponCode(rawCode);
  if (!code) return { ok: false, error: "That code isn't valid." };

  const row = await db.coupon.findUnique({ where: { code } });
  if (!row) return { ok: false, error: "That code isn't valid." };

  // Every company's paid orders count towards "first N companies". One
  // query after the other: this often runs inside a transaction.
  const paidUses = await db.billingPayment.count({ where: { couponId: row.id, status: "PAID" } });
  const ours = await db.billingPayment.findMany({
    where: { tenantId, couponId: row.id },
    select: { id: true, status: true, createdAt: true },
  });

  const coupon: CouponRecord & { id: string } = {
    id: row.id,
    code: row.code,
    kind: row.kind,
    percent: row.percent,
    amountRupees: row.amountRupees,
    capRupees: row.capRupees,
    active: row.active,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    maxUses: row.maxUses,
  };
  // The coupon's own rules first (switched off, dates, fully used), then
  // the company's orders with it.
  const refusal =
    couponRefusal(coupon, { now, paidUses, usedByCompany: false }) ?? companyCodeRefusal(ours, now, opts);
  return refusal ? { ok: false, error: refusal } : { ok: true, coupon };
}

/**
 * Why checkout's second look refused: the code itself can't be used now
 * (`coupon_refused`: the customer must take it off), or the code is fine
 * but its terms were edited since Apply and the total is now more than the
 * customer saw (`price_changed`: `coupon` carries the terms just read, so
 * the page can show the new price and the next Pay goes through).
 */
export type CouponRecheck =
  | { kind: "coupon_refused"; error: string }
  | { kind: "price_changed"; error: string; coupon: CouponTerms };

/**
 * Checkout's second look at the code, run by openCheckoutOrderTx once it
 * holds the company's lock (checkout.ts): the company's open orders with
 * the code count now, except the ones in `ignoreOrderIds` (the order this
 * same purchase would reuse). The price is worked out again with the terms
 * just read, and refused only if it is now more than the customer saw.
 * Returns why it refused, or null when the code can be used.
 */
export async function recheckCouponUnderLock(
  tx: Tx,
  input: {
    code: string;
    tenantId: string;
    now: Date;
    ignoreOrderIds: string[];
    quotedTotalPaise: number;
    /** The order total with these coupon terms. */
    totalWith: (terms: CouponTerms) => number;
  },
): Promise<CouponRecheck | null> {
  const again = await findUsableCoupon(tx, input.code, input.tenantId, input.now, {
    countOpenOrders: true,
    ignoreOrderIds: input.ignoreOrderIds,
  });
  if (!again.ok) return { kind: "coupon_refused", error: again.error };
  const total = input.totalWith(again.coupon);
  return total > input.quotedTotalPaise
    ? { kind: "price_changed", error: priceChangedMessage(total), coupon: couponTerms(again.coupon) }
    : null;
}
