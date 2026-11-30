/**
 * The coupon step of opening a checkout order (lib/billing/checkout.ts),
 * with a stand-in transaction: the code is checked after the company's
 * lock is held, a refusal makes no Razorpay order and no payment row, and
 * a retry of the same purchase passes its open order as "not a second use".
 */
import { describe, expect, it } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { openCheckoutOrderTx } from "@/lib/billing/checkout";
import { recheckCouponUnderLock, type CouponRecheck } from "@/lib/billing/coupon-store";
import type { CouponTerms } from "@/lib/billing/coupons";
import { quote } from "@/lib/billing/pricing";

const NOW = new Date("2026-12-05T06:00:00.000Z");
const BUYER = { name: "Demo Co", gstin: "", address: "1 Test Road", city: "Jaipur", state: "Rajasthan", pincode: "302001", email: "" };
const PLAN = { priceMonthly: 1499, priceAnnual: 14990, includedEmployees: 25, extraEmployeeMonthly: 49, extraEmployeeAnnual: 490 };
const COUPON = { code: "DIWALI25", kind: "PERCENT" as const, percent: 25, amountRupees: null, capRupees: null };
const q = quote({ plan: PLAN, cycle: "MONTHLY", employees: 30, sellerState: "Rajasthan", buyerState: "Rajasthan", coupon: COUPON });

function fakeTx(existing: Array<Record<string, unknown>> = []) {
  const log: string[] = [];
  const created: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: async () => {
      log.push("lock");
      return 1;
    },
    billingPayment: {
      findMany: async () => {
        log.push("load");
        return existing;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        log.push("create row");
        created.push(data);
        return data;
      },
    },
    auditEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        audits.push(data);
        return data;
      },
    },
  } as unknown as Prisma.TransactionClient;
  const createOrder = async () => {
    log.push("razorpay order");
    return { id: "order_new" };
  };
  return { tx, log, created, audits, createOrder };
}

function input(stillUsable: (ignore: string[]) => Promise<CouponRecheck | null>, quoted = q) {
  return {
    tenant: { id: "t1", name: "Demo Co", slug: "demo" },
    plan: { id: "p1", key: "core", name: "Core" },
    quote: quoted,
    buyer: BUYER,
    createdById: "u1",
    now: NOW,
    coupon: { id: "c1", code: "DIWALI25", stillUsable } as { id: string; code: string; stillUsable: typeof stillUsable } | null,
  };
}

describe("opening an order with a coupon", () => {
  it("checks the code after the lock, then records it on the payment and in the audit", async () => {
    const f = fakeTx();
    const seen: string[][] = [];
    const result = await openCheckoutOrderTx(
      f.tx,
      input(async (ignore) => {
        f.log.push("check coupon");
        seen.push(ignore);
        return null;
      }),
      f.createOrder,
    );
    expect(result).toEqual({ kind: "created", orderId: "order_new" });
    expect(f.log).toEqual(["lock", "load", "check coupon", "razorpay order", "create row"]);
    expect(seen).toEqual([[]]);
    expect(f.created[0]).toMatchObject({
      couponId: "c1",
      couponCode: "DIWALI25",
      discountPaise: q.discountPaise,
      grossPaise: q.grossPaise,
      totalPaise: q.totalPaise,
    });
    expect(q.discountPaise).toBeGreaterThan(0);
    expect(f.audits[0].after).toMatchObject({ couponCode: "DIWALI25", discountPaise: q.discountPaise });
  });

  it("a refused code makes no Razorpay order and no payment row", async () => {
    const f = fakeTx();
    const refusal: CouponRecheck = { kind: "coupon_refused", error: "That code isn't valid." };
    const result = await openCheckoutOrderTx(f.tx, input(async () => refusal), f.createOrder);
    expect(result).toEqual({ kind: "refused", refusal });
    expect(f.log).toEqual(["lock", "load"]);
    expect(f.created).toHaveLength(0);
    expect(f.audits).toHaveLength(0);
  });

  it("a price changed under the lock is passed back with the fresh terms, and makes no order", async () => {
    const f = fakeTx();
    const refusal: CouponRecheck = {
      kind: "price_changed",
      error: "The price has changed to ₹1. Check it and press Pay again.",
      coupon: { ...COUPON, percent: 10 },
    };
    const result = await openCheckoutOrderTx(f.tx, input(async () => refusal), f.createOrder);
    expect(result).toEqual({ kind: "refused", refusal });
    expect(f.log).toEqual(["lock", "load"]);
    expect(f.created).toHaveLength(0);
  });

  it("pressing Pay again for the same purchase passes the open order as not a second use, and reuses it", async () => {
    const open = {
      id: "row-open",
      razorpayOrderId: "order_open",
      status: "CREATED",
      planKey: "core",
      cycle: "MONTHLY",
      totalPaise: q.totalPaise,
      buyer: BUYER,
      couponCode: "DIWALI25",
      createdAt: new Date(NOW.getTime() - 5 * 60 * 1000),
      paidAt: null,
    };
    const f = fakeTx([open]);
    const seen: string[][] = [];
    const result = await openCheckoutOrderTx(
      f.tx,
      input(async (ignore) => {
        seen.push(ignore);
        return null;
      }),
      f.createOrder,
    );
    expect(result).toEqual({ kind: "reused", orderId: "order_open" });
    expect(seen).toEqual([["row-open"]]);
    expect(f.created).toHaveLength(0);
  });

  it("an open order without the code is not reused for a purchase with it", async () => {
    const f = fakeTx([
      {
        id: "row-plain",
        razorpayOrderId: "order_plain",
        status: "CREATED",
        planKey: "core",
        cycle: "MONTHLY",
        totalPaise: q.totalPaise,
        buyer: BUYER,
        couponCode: null,
        createdAt: new Date(NOW.getTime() - 5 * 60 * 1000),
        paidAt: null,
      },
    ]);
    const seen: string[][] = [];
    const result = await openCheckoutOrderTx(
      f.tx,
      input(async (ignore) => {
        seen.push(ignore);
        return null;
      }),
      f.createOrder,
    );
    expect(result).toEqual({ kind: "created", orderId: "order_new" });
    expect(seen).toEqual([[]]);
  });

  it("a coupon that takes nothing off is still recorded on the payment", async () => {
    // 1% of ₹50 rounds down to ₹0.
    const tiny = { ...PLAN, priceMonthly: 50 };
    const zero = quote({
      plan: tiny,
      cycle: "MONTHLY",
      employees: 1,
      sellerState: "Rajasthan",
      buyerState: "Rajasthan",
      coupon: { ...COUPON, percent: 1 },
    });
    expect(zero.discountPaise).toBe(0);
    const f = fakeTx();
    const result = await openCheckoutOrderTx(f.tx, input(async () => null, zero), f.createOrder);
    expect(result.kind).toBe("created");
    expect(f.created[0]).toMatchObject({ couponId: "c1", couponCode: "DIWALI25", discountPaise: 0, grossPaise: zero.grossPaise });
  });
});

describe("opening an order without a coupon", () => {
  it("writes the row as before coupons: no coupon, no discount, no gross", async () => {
    const plain = quote({ plan: PLAN, cycle: "MONTHLY", employees: 30, sellerState: "Rajasthan", buyerState: "Rajasthan" });
    const f = fakeTx();
    const result = await openCheckoutOrderTx(f.tx, { ...input(async () => null, plain), coupon: null }, f.createOrder);
    expect(result.kind).toBe("created");
    expect(f.created[0]).toMatchObject({ couponId: null, couponCode: null, discountPaise: 0, grossPaise: null });
    expect(f.audits[0].after).toMatchObject({ couponCode: null, discountPaise: 0 });
  });
});

describe("checking the coupon again under the checkout lock", () => {
  const ROW = {
    id: "c1",
    code: "DIWALI25",
    kind: "PERCENT" as const,
    percent: 25,
    amountRupees: null,
    capRupees: null,
    active: true,
    validFrom: new Date("2026-12-01T00:00:00Z"),
    validUntil: null,
    maxUses: null,
  };
  const STARTED = (n: number) =>
    `Your company started a payment with that code a few minutes ago. Complete it, or try again in ${n} minutes.`;

  function couponTx(opts: { row?: typeof ROW | null; paidUses?: number; ours?: Array<{ id: string; status: string; createdAt: Date }> }) {
    const wheres: unknown[] = [];
    const tx = {
      coupon: { findUnique: async () => (opts.row === undefined ? ROW : opts.row) },
      billingPayment: {
        count: async ({ where }: { where: unknown }) => {
          wheres.push(where);
          return opts.paidUses ?? 0;
        },
        findMany: async ({ where }: { where: unknown }) => {
          wheres.push(where);
          return opts.ours ?? [];
        },
      },
    } as unknown as Prisma.TransactionClient;
    return { tx, wheres };
  }
  const totals: CouponTerms[] = [];
  const recheck = (tx: Prisma.TransactionClient, over: Partial<Parameters<typeof recheckCouponUnderLock>[1]> = {}) =>
    recheckCouponUnderLock(tx, {
      code: "DIWALI25",
      tenantId: "t1",
      now: NOW,
      ignoreOrderIds: [],
      quotedTotalPaise: q.totalPaise,
      totalWith: (terms) => {
        totals.push(terms);
        return q.totalPaise;
      },
      ...over,
    });
  const openOrder = { id: "row-open", status: "CREATED", createdAt: new Date(NOW.getTime() - 5 * 60 * 1000) };

  it("passes a usable code, re-pricing with the terms just read", async () => {
    totals.length = 0;
    const { tx, wheres } = couponTx({});
    expect(await recheck(tx)).toBeNull();
    expect(totals[0]).toMatchObject({ code: "DIWALI25", kind: "PERCENT", percent: 25 });
    expect(wheres).toEqual([{ couponId: "c1", status: "PAID" }, { tenantId: "t1", couponId: "c1" }]);
  });

  it("counts the company's other open order with the code", async () => {
    const { tx } = couponTx({ ours: [openOrder] });
    expect(await recheck(tx)).toEqual({ kind: "coupon_refused", error: STARTED(25) });
  });

  it("doesn't count the order this same purchase reuses", async () => {
    const { tx } = couponTx({ ours: [openOrder] });
    expect(await recheck(tx, { ignoreOrderIds: ["row-open"] })).toBeNull();
  });

  it("a paid use still reads 'already used'", async () => {
    const { tx } = couponTx({ ours: [openOrder, { id: "row-paid", status: "PAID", createdAt: new Date("2026-06-01T00:00:00Z") }] });
    expect(await recheck(tx, { ignoreOrderIds: ["row-open"] })).toEqual({
      kind: "coupon_refused",
      error: "Your company has already used that code.",
    });
  });

  it("refuses a code switched off since Apply", async () => {
    const { tx } = couponTx({ row: { ...ROW, active: false } });
    expect(await recheck(tx)).toEqual({ kind: "coupon_refused", error: "That code isn't valid." });
  });

  it("refuses when the terms now give a higher total than the customer saw, handing back only the fresh terms", async () => {
    const { tx } = couponTx({ row: { ...ROW, percent: 10 } });
    expect(await recheck(tx, { totalWith: () => q.totalPaise + 100 })).toEqual({
      kind: "price_changed",
      error: `The price has changed to ₹${((q.totalPaise + 100) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}. Check it and press Pay again.`,
      // Exactly the terms: no id, dates, limits or switch.
      coupon: { code: "DIWALI25", kind: "PERCENT", percent: 10, amountRupees: null, capRupees: null },
    });
  });

  it("doesn't refuse when the terms now give a lower total", async () => {
    const { tx } = couponTx({});
    expect(await recheck(tx, { totalWith: () => q.totalPaise - 100 })).toBeNull();
  });
});
