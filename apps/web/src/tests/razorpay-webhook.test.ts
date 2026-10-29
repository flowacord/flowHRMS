/**
 * The Razorpay webhook endpoint, fed deliveries signed by the Razorpay
 * stand-in: a forged signature is refused, a payment is settled, a repeat
 * or a duplicate is acknowledged (so Razorpay stops retrying), and only a
 * real failure asks for a retry. Settlement itself is mocked here; it is
 * tested against the database in billing-idempotency-integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const settlePayment = vi.fn();
const updateMany = vi.fn().mockResolvedValue({ count: 1 });

vi.mock("@/lib/billing/activate", () => ({ settlePayment: (...a: unknown[]) => settlePayment(...a) }));
vi.mock("@/lib/billing/razorpay", () => ({
  razorpayKeys: () => ({ keyId: "rzp_test_x", keySecret: "key_secret_test", webhookSecret: "whsec_test" }),
}));
vi.mock("@/lib/db", () => ({ getDb: () => ({ billingPayment: { updateMany } }) }));

import { POST } from "@/app/api/razorpay/webhook/route";
import { MockRazorpay } from "@/lib/billing/mock-razorpay";

function deliver(rawBody: string, signature: string) {
  return POST(new Request("http://localhost/api/razorpay/webhook", {
    method: "POST",
    headers: { "x-razorpay-signature": signature, "content-type": "application/json" },
    body: rawBody,
  }));
}

async function paidPayment() {
  const rz = new MockRazorpay();
  const order = await rz.createOrder({ amountPaise: 117_882, receipt: "fh_demo" });
  const payment = rz.pay(order.id, "captured");
  return { rz, order, payment };
}

beforeEach(() => {
  settlePayment.mockReset();
  updateMany.mockClear();
});

describe("Razorpay webhook", () => {
  it("refuses a delivery whose signature does not match", async () => {
    const { rz, payment } = await paidPayment();
    const hook = rz.webhook("payment.captured", payment.id, "someone-elses-secret");
    const res = await deliver(hook.rawBody, hook.signature);
    expect(res.status).toBe(401);
    expect(settlePayment).not.toHaveBeenCalled();
  });

  it("settles payment.captured for the order and payment Razorpay names", async () => {
    const { rz, order, payment } = await paidPayment();
    settlePayment.mockResolvedValue({ ok: true, id: "row", invoiceNumber: "FH/2627/00001", paidUntil: new Date(), already: false });
    const hook = rz.webhook("payment.captured", payment.id, "whsec_test");
    const res = await deliver(hook.rawBody, hook.signature);
    expect(res.status).toBe(200);
    expect(settlePayment).toHaveBeenCalledWith({ orderId: order.id, razorpayPaymentId: payment.id });
  });

  it("acknowledges the same payment delivered again (already settled)", async () => {
    const { rz, payment } = await paidPayment();
    settlePayment.mockResolvedValue({ ok: true, id: "row", invoiceNumber: "FH/2627/00001", paidUntil: new Date(), already: true });
    const hook = rz.webhook("order.paid", payment.id, "whsec_test");
    expect((await deliver(hook.rawBody, hook.signature)).status).toBe(200);
    expect((await deliver(hook.rawBody, hook.signature)).status).toBe(200);
  });

  it("acknowledges a duplicate payment, which is held for a refund", async () => {
    const { rz, payment } = await paidPayment();
    settlePayment.mockResolvedValue({ ok: false, error: "duplicate", duplicate: true });
    const hook = rz.webhook("payment.captured", payment.id, "whsec_test");
    const res = await deliver(hook.rawBody, hook.signature);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ duplicate: true });
  });

  it("asks Razorpay to retry when settling failed for another reason", async () => {
    const { rz, payment } = await paidPayment();
    settlePayment.mockResolvedValue({ ok: false, error: "We couldn't confirm the payment with Razorpay just now." });
    const hook = rz.webhook("payment.captured", payment.id, "whsec_test");
    expect((await deliver(hook.rawBody, hook.signature)).status).toBe(500);
  });

  it("records payment.failed on the open order without settling anything", async () => {
    const rz = new MockRazorpay();
    const order = await rz.createOrder({ amountPaise: 117_882, receipt: "fh_demo" });
    const failed = rz.pay(order.id, "failed");
    const hook = rz.webhook("payment.failed", failed.id, "whsec_test");
    expect((await deliver(hook.rawBody, hook.signature)).status).toBe(200);
    expect(settlePayment).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith({
      where: { razorpayOrderId: order.id, status: "CREATED" },
      data: { failureReason: "Payment was declined by the bank." },
    });
  });
});
