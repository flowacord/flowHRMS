import { createHmac, randomBytes } from "node:crypto";
import type { RazorpayOrder, RazorpayPayment } from "./razorpay";

/**
 * An in-memory stand-in for Razorpay, for tests and the billing simulator
 * (scripts/billing-simulate.ts). It never talks to Razorpay and never
 * moves money. It keeps to the rules FlowHRMS relies on:
 *
 * - an order is created for an amount and can be paid once; a payment
 *   attempt on an order that is already paid is refused;
 * - a payment is "authorized" and then "captured" (for the order's exact
 *   amount), or it fails with a reason;
 * - webhooks carry { event, payload.payment.entity } and are signed with
 *   HMAC-SHA256 of the raw body, like Razorpay's x-razorpay-signature.
 *
 * Ids look like Razorpay's but say "mock" (order_mock_…, pay_mock_…), so
 * a simulated row can never be mistaken for a real one.
 */

export const MOCK_ORDER_PREFIX = "order_mock_";
export const MOCK_PAYMENT_PREFIX = "pay_mock_";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
function mockId(prefix: string): string {
  const bytes = randomBytes(10);
  return prefix + Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export function isMockId(id: string | null | undefined): boolean {
  return Boolean(id && (id.startsWith(MOCK_ORDER_PREFIX) || id.startsWith(MOCK_PAYMENT_PREFIX)));
}

export class MockRazorpayError extends Error {}

type OrderState = RazorpayOrder & {
  status: "created" | "attempted" | "paid";
  receipt: string;
  notes: Record<string, string>;
};

export type MockOutcome = "captured" | "authorized" | "failed";

export class MockRazorpay {
  readonly orders = new Map<string, OrderState>();
  readonly payments = new Map<string, RazorpayPayment>();
  /** Every call, in order, so a test can assert how often Razorpay was asked. */
  readonly calls: string[] = [];

  createOrder = async (input: { amountPaise: number; receipt: string; notes?: Record<string, string> }): Promise<RazorpayOrder> => {
    this.calls.push("createOrder");
    if (!Number.isInteger(input.amountPaise) || input.amountPaise < 100) {
      throw new MockRazorpayError("The amount must be at least ₹1.");
    }
    const order: OrderState = {
      id: mockId(MOCK_ORDER_PREFIX),
      amount: input.amountPaise,
      currency: "INR",
      receipt: input.receipt,
      status: "created",
      notes: input.notes ?? {},
    };
    this.orders.set(order.id, order);
    return order;
  };

  /** The customer pays (or tries to) in Checkout. */
  pay(orderId: string, outcome: MockOutcome = "captured", method = "upi"): RazorpayPayment {
    this.calls.push("pay");
    const order = this.orders.get(orderId);
    if (!order) throw new MockRazorpayError("The order id provided does not exist.");
    if (order.status === "paid") throw new MockRazorpayError("Order is already paid.");
    const payment: RazorpayPayment = {
      id: mockId(MOCK_PAYMENT_PREFIX),
      order_id: order.id,
      amount: order.amount,
      currency: "INR",
      status: outcome === "failed" ? "failed" : outcome,
      method,
      error_description: outcome === "failed" ? "Payment was declined by the bank." : null,
    };
    this.payments.set(payment.id, payment);
    order.status = outcome === "captured" ? "paid" : "attempted";
    return payment;
  }

  fetchPayment = async (paymentId: string): Promise<RazorpayPayment> => {
    this.calls.push("fetchPayment");
    const payment = this.payments.get(paymentId);
    if (!payment) throw new MockRazorpayError("The id provided does not exist.");
    return { ...payment };
  };

  capturePayment = async (paymentId: string, amountPaise: number): Promise<RazorpayPayment> => {
    this.calls.push("capturePayment");
    const payment = this.payments.get(paymentId);
    if (!payment) throw new MockRazorpayError("The id provided does not exist.");
    if (payment.status !== "authorized") throw new MockRazorpayError("This payment has already been captured.");
    if (payment.amount !== amountPaise) throw new MockRazorpayError("Capture amount must be equal to the amount authorized.");
    payment.status = "captured";
    const order = payment.order_id ? this.orders.get(payment.order_id) : undefined;
    if (order) order.status = "paid";
    return { ...payment };
  };

  /** A signed webhook delivery, exactly as FlowHRMS's endpoint receives it. */
  webhook(event: "payment.captured" | "order.paid" | "payment.failed", paymentId: string, secret: string) {
    const payment = this.payments.get(paymentId);
    if (!payment) throw new MockRazorpayError("The id provided does not exist.");
    const rawBody = JSON.stringify({
      entity: "event",
      event,
      payload: { payment: { entity: { ...payment, entity: "payment" } } },
      created_at: Math.floor(Date.now() / 1000),
    });
    return { rawBody, signature: createHmac("sha256", secret).update(rawBody).digest("hex") };
  }

  /** Checkout's signed success reply: HMAC of "order_id|payment_id" with the key secret. */
  checkoutReply(paymentId: string, keySecret: string) {
    const payment = this.payments.get(paymentId);
    if (!payment?.order_id) throw new MockRazorpayError("The id provided does not exist.");
    return {
      orderId: payment.order_id,
      paymentId: payment.id,
      signature: createHmac("sha256", keySecret).update(`${payment.order_id}|${payment.id}`).digest("hex"),
    };
  }
}
