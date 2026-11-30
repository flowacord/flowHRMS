/**
 * Paying once, against the real database, with the Razorpay stand-in:
 *
 *   ended trial (paused) → checkout twice (one order) → pay → settle twice
 *   (one invoice) → checkout again (refused, just paid) → a second order
 *   paid anyway (held as a duplicate, plan not extended) → the status the
 *   app reads at each step.
 *
 * Everything runs in a transaction that is always rolled back — the
 * company, its orders, the invoice and the invoice counter — so nothing is
 * left behind and no real invoice number is used up.
 */
import { describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);

vi.mock("server-only", () => ({}));

import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { issueInvoiceTx } from "@/lib/billing/activate";
import { openCheckoutOrderTx } from "@/lib/billing/checkout";
import { MockRazorpay } from "@/lib/billing/mock-razorpay";
import { quote } from "@/lib/billing/pricing";
import { normaliseSeller } from "@/lib/billing/seller";
import { subscriptionStatus } from "@/lib/billing/subscription-status";

class Rollback extends Error {}

const d = describe.skipIf(!HAS_DB);
const DAY = 24 * 60 * 60 * 1000;
const BUYER = { name: "Idempotency Test Co", gstin: "", address: "1 Test Road", city: "Jaipur", state: "Rajasthan", pincode: "302001", email: "" };

async function statusOf(tx: Prisma.TransactionClient, tenantId: string) {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { plan: true, trialEndsAt: true, paidUntil: true, billingCycle: true, billingPlan: { select: { key: true, name: true } } },
  });
  const lastPayment = await tx.billingPayment.findFirst({
    where: { tenantId },
    orderBy: { updatedAt: "desc" },
    select: { status: true, planName: true, totalPaise: true, invoiceNumber: true, paidAt: true, failureReason: true },
  });
  return subscriptionStatus({ tenant, lastPayment, canManageBilling: true, now: new Date() });
}

d("paying once (integration, rolled back)", () => {
  it("one order, one invoice, one plan extension — however often it is reported", async () => {
    const seen: Record<string, unknown> = {};
    try {
      await getDb().$transaction(
        async (tx) => {
          const rz = new MockRazorpay();
          const t = await tx.tenant.create({
            data: { slug: `idem-test-${Date.now()}`, name: "Idempotency Test Co", plan: "TRIAL", trialEndsAt: new Date(Date.now() - DAY) },
          });
          const user = await tx.user.findFirstOrThrow({ select: { id: true } });
          const plan = await tx.billingPlan.findUniqueOrThrow({ where: { key: "core" } });
          const q = quote({ plan, cycle: "MONTHLY", employees: 10, sellerState: "Rajasthan", buyerState: "Rajasthan" });
          const tenant = { id: t.id, name: t.name, slug: t.slug };
          const open = (buyer: typeof BUYER) =>
            openCheckoutOrderTx(
              tx,
              { tenant, plan: { id: plan.id, key: plan.key, name: plan.name }, quote: q, buyer, createdById: user.id, now: new Date(), coupon: null },
              rz.createOrder,
            );

          seen.beforePaying = await statusOf(tx, t.id);

          // A double click: the second checkout reuses the first order.
          const first = await open(BUYER);
          const again = await open(BUYER);
          seen.first = first;
          seen.again = again;
          seen.ordersAfterDoubleClick = await tx.billingPayment.count({ where: { tenantId: t.id } });
          seen.razorpayOrdersCreated = rz.calls.filter((c) => c === "createOrder").length;

          // Paid in Checkout, then reported twice (Checkout and the webhook).
          const orderId = (first as { orderId: string }).orderId;
          const payment = rz.pay(orderId, "captured");
          const row = await tx.billingPayment.findUniqueOrThrow({ where: { razorpayOrderId: orderId } });
          const seller = normaliseSeller({ legalName: "Flowacord Test", gstin: "08AAPFU0939F1ZV", address: "X", state: "Rajasthan" });
          const settle = () =>
            issueInvoiceTx(tx, { paymentRowId: row.id, razorpay: { id: payment.id, method: "upi" }, seller, planModules: null, now: new Date() });
          const settled = await settle();
          const repeated = await settle();
          seen.settledInvoice = settled.row.invoiceNumber;
          seen.repeatedAlready = repeated.already;
          seen.repeatedInvoice = repeated.row.invoiceNumber;
          const paidTenant = await tx.tenant.findUniqueOrThrow({ where: { id: t.id } });
          seen.paidUntil = paidTenant.paidUntil?.toISOString();
          seen.afterPaying = await statusOf(tx, t.id);

          // Checkout again straight away: refused, the payment just landed.
          seen.checkoutAfterPaying = await open(BUYER);

          // A second order paid anyway (made before the first was paid, with
          // other invoice details so it was not reused): held as a duplicate.
          const other = await rz.createOrder({ amountPaise: q.totalPaise, receipt: "second" });
          await tx.billingPayment.create({
            data: {
              tenantId: t.id, tenantName: t.name, planId: plan.id, planKey: plan.key, planName: plan.name,
              cycle: q.cycle, months: q.months, employees: q.employees, baseRupees: q.baseRupees,
              includedEmployees: q.includedEmployees, extraEmployees: q.extraEmployees, extraRateRupees: q.extraRateRupees,
              subtotalPaise: q.subtotalPaise, cgstPaise: q.cgstPaise, sgstPaise: q.sgstPaise, igstPaise: q.igstPaise,
              totalPaise: q.totalPaise, razorpayOrderId: other.id, buyer: { ...BUYER, name: "Another Name" },
            },
          });
          const otherRow = await tx.billingPayment.findUniqueOrThrow({ where: { razorpayOrderId: other.id } });
          const otherPayment = rz.pay(other.id, "captured");
          const settleOther = () =>
            issueInvoiceTx(tx, { paymentRowId: otherRow.id, razorpay: { id: otherPayment.id, method: "upi" }, seller, planModules: null, now: new Date() });
          const dup = await settleOther();
          await settleOther();
          seen.duplicateOf = "duplicateOf" in dup ? dup.duplicateOf?.invoiceNumber : null;
          const heldRow = await tx.billingPayment.findUniqueOrThrow({ where: { id: otherRow.id } });
          seen.held = { status: heldRow.status, invoiceNumber: heldRow.invoiceNumber, reason: heldRow.failureReason };
          seen.paidUntilAfterDuplicate = (await tx.tenant.findUniqueOrThrow({ where: { id: t.id } })).paidUntil?.toISOString();
          seen.duplicateAudits = await tx.auditEvent.count({ where: { tenantId: t.id, action: "billing.duplicate_payment" } });
          seen.paymentAudits = await tx.auditEvent.count({ where: { tenantId: t.id, action: "billing.payment_received" } });
          seen.afterDuplicate = await statusOf(tx, t.id);

          throw new Rollback();
        },
        { timeout: 60_000, maxWait: 10_000 },
      );
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }

    expect(seen.beforePaying).toMatchObject({ state: "trial_ended", paused: true });

    expect(seen.first).toMatchObject({ kind: "created" });
    expect(seen.again).toEqual({ kind: "reused", orderId: (seen.first as { orderId: string }).orderId });
    expect(seen.ordersAfterDoubleClick).toBe(1);
    expect(seen.razorpayOrdersCreated).toBe(1);

    expect(seen.settledInvoice).toMatch(/^FH\/\d{4}\/\d{5}$/);
    expect(seen.repeatedAlready).toBe(true);
    expect(seen.repeatedInvoice).toBe(seen.settledInvoice);
    expect(seen.afterPaying).toMatchObject({ state: "paid", paused: false, plan: { key: "core" }, cycle: "MONTHLY" });

    expect(seen.checkoutAfterPaying).toEqual({ kind: "recently_paid" });

    expect(seen.duplicateOf).toBe(seen.settledInvoice);
    expect(seen.held).toMatchObject({ status: "CREATED", invoiceNumber: null, reason: expect.stringMatching(/^Duplicate of FH\//) });
    expect(seen.paidUntilAfterDuplicate).toBe(seen.paidUntil);
    expect(seen.duplicateAudits).toBe(1);
    expect(seen.paymentAudits).toBe(1);
    expect(seen.afterDuplicate).toMatchObject({ state: "paid", paused: false });
  }, 90_000);
});
