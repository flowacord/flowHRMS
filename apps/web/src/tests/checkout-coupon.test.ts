/**
 * The coupon step of opening a checkout order (lib/billing/checkout.ts),
 * with a stand-in transaction: the code is checked after the company's
 * lock is held, a refusal makes no Razorpay order and no payment row, and
 * a retry of the same purchase passes its open order as "not a second use".
 */
import { describe, expect, it } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { openCheckoutOrderTx } from "@/lib/billing/checkout";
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

function input(stillUsable: (ignore: string[]) => Promise<string | null>) {
  return {
    tenant: { id: "t1", name: "Demo Co", slug: "demo" },
    plan: { id: "p1", key: "core", name: "Core" },
    quote: q,
    buyer: BUYER,
    createdById: "u1",
    now: NOW,
    coupon: { id: "c1", code: "DIWALI25", stillUsable },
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
    const result = await openCheckoutOrderTx(f.tx, input(async () => "That code isn't valid."), f.createOrder);
    expect(result).toEqual({ kind: "refused", error: "That code isn't valid." });
    expect(f.log).toEqual(["lock", "load"]);
    expect(f.created).toHaveLength(0);
    expect(f.audits).toHaveLength(0);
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
});
