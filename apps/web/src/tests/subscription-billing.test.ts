/**
 * Subscriptions bought on the website, read by the app: the idempotency
 * rules that stop a second payment, the status the app is given for each
 * state the database can hold, and the Razorpay stand-in the simulator and
 * the integration tests use. Pure — no database, no network.
 */
import { describe, expect, it } from "vitest";
import {
  DUPLICATE_WINDOW_MINUTES,
  ORDER_REUSE_MINUTES,
  RECENT_PAYMENT_MINUTES,
  duplicatePaymentOf,
  duplicateReason,
  recentlyPaid,
  reusableOrder,
  sameBuyer,
  type OrderLike,
} from "@/lib/billing/idempotency";
import { MockRazorpay, MockRazorpayError, isMockId } from "@/lib/billing/mock-razorpay";
import { addMonths, GRACE_DAYS, periodStart } from "@/lib/billing/pricing";
import { checkoutSignatureValid, webhookSignatureValid } from "@/lib/billing/signature";
import { subscriptionStatus, type StatusInput } from "@/lib/billing/subscription-status";

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const NOW = new Date("2026-10-29T06:30:00.000Z");
const BUYER = { name: "Demo Co", gstin: "", address: "1 Test Road", city: "Jaipur", state: "Rajasthan", pincode: "302001", email: "owner@demo.example" };

function order(over: Partial<OrderLike> = {}): OrderLike {
  return {
    id: over.id ?? "row-1",
    razorpayOrderId: over.razorpayOrderId ?? "order_mock_1",
    status: "CREATED",
    planKey: "core",
    cycle: "MONTHLY",
    totalPaise: 117_882,
    buyer: BUYER,
    createdAt: new Date(NOW.getTime() - 5 * MIN),
    paidAt: null,
    invoiceNumber: null,
    ...over,
  };
}

describe("idempotency — starting checkout again reuses the open order", () => {
  const want = { planKey: "core", cycle: "MONTHLY", totalPaise: 117_882, buyer: BUYER };

  it("reuses an open order for exactly the same purchase", () => {
    expect(reusableOrder([order()], want, NOW)?.razorpayOrderId).toBe("order_mock_1");
  });

  it("treats buyers with the same details in another key order as the same", () => {
    const shuffled = Object.fromEntries(Object.entries(BUYER).reverse());
    expect(sameBuyer(shuffled, BUYER)).toBe(true);
    expect(reusableOrder([order({ buyer: shuffled })], want, NOW)).not.toBeNull();
  });

  it("makes a new order when anything that is invoiced differs", () => {
    expect(reusableOrder([order({ planKey: "pro" })], want, NOW)).toBeNull();
    expect(reusableOrder([order({ cycle: "ANNUAL" })], want, NOW)).toBeNull();
    expect(reusableOrder([order({ totalPaise: 99_999 })], want, NOW)).toBeNull();
    expect(reusableOrder([order({ buyer: { ...BUYER, gstin: "08AAPFU0939F1ZV" } })], want, NOW)).toBeNull();
  });

  it("never reuses a paid or failed order, or one older than the window", () => {
    expect(reusableOrder([order({ status: "PAID", paidAt: NOW })], want, NOW)).toBeNull();
    expect(reusableOrder([order({ status: "FAILED" })], want, NOW)).toBeNull();
    const old = order({ createdAt: new Date(NOW.getTime() - (ORDER_REUSE_MINUTES + 1) * MIN) });
    expect(reusableOrder([old], want, NOW)).toBeNull();
  });

  it("picks the newest when several are open", () => {
    const older = order({ id: "a", razorpayOrderId: "order_mock_old", createdAt: new Date(NOW.getTime() - 20 * MIN) });
    const newer = order({ id: "b", razorpayOrderId: "order_mock_new", createdAt: new Date(NOW.getTime() - 2 * MIN) });
    expect(reusableOrder([older, newer], want, NOW)?.razorpayOrderId).toBe("order_mock_new");
  });

  it("reuses an order with a coupon only for a purchase with the same coupon", () => {
    const withCode = order({ couponCode: "DIWALI25" });
    expect(reusableOrder([withCode], { ...want, couponCode: null }, NOW)).toBeNull();
    expect(reusableOrder([withCode], want, NOW)).toBeNull();
    expect(reusableOrder([withCode], { ...want, couponCode: "DIWALI25" }, NOW)?.razorpayOrderId).toBe("order_mock_1");
    // An order made before coupons existed reads as "no coupon".
    expect(reusableOrder([order()], { ...want, couponCode: null }, NOW)).not.toBeNull();
    expect(reusableOrder([order({ couponCode: null })], { ...want, couponCode: "DIWALI25" }, NOW)).toBeNull();
  });
});

describe("idempotency — no new checkout just after a payment", () => {
  it("sees a payment that landed inside the window", () => {
    const paid = order({ status: "PAID", paidAt: new Date(NOW.getTime() - 3 * MIN) });
    expect(recentlyPaid([paid], NOW)).toBe(paid);
  });

  it("lets a renewal start once the window has passed", () => {
    const paid = order({ status: "PAID", paidAt: new Date(NOW.getTime() - (RECENT_PAYMENT_MINUTES + 1) * MIN) });
    expect(recentlyPaid([paid], NOW)).toBeNull();
  });
});

describe("idempotency — a second paid order is a duplicate", () => {
  const original = order({ id: "first", status: "PAID", paidAt: new Date(NOW.getTime() - 4 * MIN), invoiceNumber: "FH/2627/00007" });

  it("flags another order for the same plan and cycle paid within the window", () => {
    const second = order({ id: "second", razorpayOrderId: "order_mock_2" });
    expect(duplicatePaymentOf(second, [original], NOW)).toBe(original);
    expect(duplicateReason(original)).toContain("FH/2627/00007");
  });

  it("never calls an order a duplicate of itself", () => {
    expect(duplicatePaymentOf(original, [original], NOW)).toBeNull();
  });

  it("allows a different plan or cycle, and a payment outside the window", () => {
    expect(duplicatePaymentOf(order({ id: "x", planKey: "pro" }), [original], NOW)).toBeNull();
    expect(duplicatePaymentOf(order({ id: "x", cycle: "ANNUAL" }), [original], NOW)).toBeNull();
    const longAgo = { ...original, paidAt: new Date(NOW.getTime() - (DUPLICATE_WINDOW_MINUTES + 1) * MIN) };
    expect(duplicatePaymentOf(order({ id: "x" }), [longAgo], NOW)).toBeNull();
  });
});

function tenant(over: Partial<StatusInput["tenant"]> = {}): StatusInput["tenant"] {
  return { plan: "TRIAL", trialEndsAt: null, paidUntil: null, billingCycle: null, billingPlan: null, ...over };
}
const status = (t: StatusInput["tenant"], extra: Partial<StatusInput> = {}) =>
  subscriptionStatus({ tenant: t, lastPayment: null, canManageBilling: true, now: NOW, ...extra });

describe("the status the app is given, for each state in the database", () => {
  it("internal companies have full access and nothing to renew", () => {
    const s = status(tenant({ plan: "INTERNAL" }));
    expect(s).toMatchObject({ state: "internal", paused: false, plan: null, pausesAt: null, daysLeft: null });
  });

  it("a running trial counts down to the day it pauses", () => {
    const ends = new Date(NOW.getTime() + 10 * DAY);
    const s = status(tenant({ trialEndsAt: ends }));
    expect(s).toMatchObject({ state: "trial", paused: false, daysLeft: 10, trialEndsAt: ends.toISOString(), pausesAt: ends.toISOString() });
  });

  it("an ended trial is paused", () => {
    const s = status(tenant({ trialEndsAt: new Date(NOW.getTime() - DAY) }));
    expect(s).toMatchObject({ state: "trial_ended", paused: true, daysLeft: 0 });
  });

  it("a paid company names its plan and pauses a week after its period ends", () => {
    const until = new Date(NOW.getTime() + 20 * DAY);
    const s = status(tenant({ plan: "PAID", paidUntil: until, billingCycle: "MONTHLY", billingPlan: { key: "core", name: "Core" } }));
    expect(s).toMatchObject({ state: "paid", paused: false, daysLeft: 20, plan: { key: "core", name: "Core" }, cycle: "MONTHLY" });
    expect(s.pausesAt).toBe(new Date(until.getTime() + GRACE_DAYS * DAY).toISOString());
  });

  it("a lapsed period runs on in grace, then pauses", () => {
    const paid = { plan: "PAID", billingCycle: "MONTHLY", billingPlan: { key: "core", name: "Core" } };
    const grace = status(tenant({ ...paid, paidUntil: new Date(NOW.getTime() - 2 * DAY) }));
    expect(grace).toMatchObject({ state: "grace", paused: false, daysLeft: GRACE_DAYS - 2 });
    const lapsed = status(tenant({ ...paid, paidUntil: new Date(NOW.getTime() - (GRACE_DAYS + 1) * DAY) }));
    expect(lapsed).toMatchObject({ state: "lapsed", paused: true, daysLeft: 0 });
  });

  it("shows the latest payment to the owner and admins only", () => {
    const lastPayment = { status: "PAID", planName: "Core", totalPaise: 117_882, invoiceNumber: "FH/2627/00007", paidAt: NOW, failureReason: null };
    expect(status(tenant(), { lastPayment }).lastPayment).toMatchObject({ status: "PAID", invoiceNumber: "FH/2627/00007" });
    expect(status(tenant(), { lastPayment, canManageBilling: false }).lastPayment).toBeNull();
  });

  it("carries a held duplicate's reason so the owner sees why it did not apply", () => {
    const lastPayment = { status: "CREATED", planName: "Core", totalPaise: 117_882, invoiceNumber: null, paidAt: null, failureReason: "Duplicate of FH/2627/00007, already paid for the same plan. Not applied to the plan; refund due." };
    expect(status(tenant(), { lastPayment }).lastPayment?.note).toMatch(/Duplicate of FH\/2627\/00007/);
  });
});

describe("the Razorpay stand-in behaves like Razorpay", () => {
  it("takes payment for an order once", async () => {
    const rz = new MockRazorpay();
    const o = await rz.createOrder({ amountPaise: 117_882, receipt: "fh_demo_1" });
    expect(isMockId(o.id)).toBe(true);
    const p = rz.pay(o.id, "captured");
    expect(p).toMatchObject({ status: "captured", amount: 117_882, order_id: o.id });
    expect(() => rz.pay(o.id)).toThrow(MockRazorpayError);
  });

  it("captures an authorised payment for the exact amount only", async () => {
    const rz = new MockRazorpay();
    const o = await rz.createOrder({ amountPaise: 50_000, receipt: "r" });
    const p = rz.pay(o.id, "authorized");
    await expect(rz.capturePayment(p.id, 49_999)).rejects.toThrow(/equal to the amount/);
    expect((await rz.capturePayment(p.id, 50_000)).status).toBe("captured");
    await expect(rz.capturePayment(p.id, 50_000)).rejects.toThrow(/already been captured/);
  });

  it("a failed attempt leaves the order payable", async () => {
    const rz = new MockRazorpay();
    const o = await rz.createOrder({ amountPaise: 50_000, receipt: "r" });
    expect(rz.pay(o.id, "failed")).toMatchObject({ status: "failed", error_description: expect.any(String) });
    expect(rz.pay(o.id, "captured").status).toBe("captured");
  });

  it("signs webhooks and Checkout replies the way FlowHRMS verifies them", async () => {
    const rz = new MockRazorpay();
    const o = await rz.createOrder({ amountPaise: 50_000, receipt: "r" });
    const p = rz.pay(o.id);
    const hook = rz.webhook("payment.captured", p.id, "whsec_test");
    expect(webhookSignatureValid({ rawBody: hook.rawBody, signature: hook.signature, webhookSecret: "whsec_test" })).toBe(true);
    expect(webhookSignatureValid({ rawBody: hook.rawBody.replace("50000", "1"), signature: hook.signature, webhookSecret: "whsec_test" })).toBe(false);
    expect(JSON.parse(hook.rawBody).payload.payment.entity).toMatchObject({ id: p.id, order_id: o.id, status: "captured" });
    const reply = rz.checkoutReply(p.id, "key_secret_test");
    expect(checkoutSignatureValid({ ...reply, keySecret: "key_secret_test" })).toBe(true);
    expect(checkoutSignatureValid({ ...reply, keySecret: "another_secret" })).toBe(false);
  });
});

describe("end to end: a company through its whole life, as the app sees it", () => {
  it("trial → paused → pays → paid → grace → paused → pays again", () => {
    const plan = { key: "core", name: "Core" };
    let t = tenant({ trialEndsAt: new Date(NOW.getTime() + 14 * DAY) });
    const at = (days: number) => new Date(NOW.getTime() + days * DAY);
    const see = (when: Date) => subscriptionStatus({ tenant: t, lastPayment: null, canManageBilling: false, now: when });

    expect(see(at(0))).toMatchObject({ state: "trial", paused: false, daysLeft: 14 });
    expect(see(at(15))).toMatchObject({ state: "trial_ended", paused: true });

    // The owner pays on the website on day 15: what issueInvoiceTx writes.
    const start = periodStart(t, at(15));
    t = { ...t, plan: "PAID", trialEndsAt: null, paidUntil: addMonths(start, 1), billingCycle: "MONTHLY", billingPlan: plan };
    expect(see(at(15))).toMatchObject({ state: "paid", paused: false, plan });
    expect(see(at(46))).toMatchObject({ state: "grace", paused: false });
    expect(see(at(55))).toMatchObject({ state: "lapsed", paused: true });

    // Renewing after the pause starts from the day of payment, not the old end.
    const renewed = periodStart(t, at(55));
    expect(renewed.getTime()).toBe(at(55).getTime());
    t = { ...t, paidUntil: addMonths(renewed, 1) };
    expect(see(at(56))).toMatchObject({ state: "paid", paused: false });
  });
});
