import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { companyUsedCode, couponRefusal, normaliseCouponCode, type CouponRecord } from "./coupons";

type Tx = Prisma.TransactionClient;

export type UsableCoupon = { ok: true; coupon: CouponRecord & { id: string } } | { ok: false; error: string };

/**
 * Can this company use this code now? Reads the coupon and how often it has
 * been used, then applies the rules in coupons.ts (couponRefusal).
 *
 * `opts` says which of the company's own orders count as it having used
 * the code (companyUsedCode): by default only paid ones — what Apply asks.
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
  const refusal = couponRefusal(coupon, { now, paidUses, usedByCompany: companyUsedCode(ours, now, opts) });
  return refusal ? { ok: false, error: refusal } : { ok: true, coupon };
}
