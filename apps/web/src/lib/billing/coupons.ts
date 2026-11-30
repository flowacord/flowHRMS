import { z } from "zod";
import { ORDER_REUSE_MINUTES } from "./idempotency";

export type CouponTerms = {
  code: string;
  kind: "PERCENT" | "FIXED";
  percent: number | null;
  amountRupees: number | null;
  capRupees: number | null;
};

export type CouponRecord = CouponTerms & {
  active: boolean;
  validFrom: Date;
  validUntil: Date | null;
  maxUses: number | null;
};

/** Only the terms of a coupon: what the browser may see to show the discount. */
export function couponTerms(c: CouponTerms): CouponTerms {
  return { code: c.code, kind: c.kind, percent: c.percent, amountRupees: c.amountRupees, capRupees: c.capRupees };
}

/** Trim and upper-case a typed code; null when it isn't a plausible code. */
export function normaliseCouponCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return /^[A-Z0-9-]{3,20}$/.test(code) ? code : null;
}

/** Whole rupees off `grossRupees`. Never takes the bill to zero (at least ₹1 is left). */
export function couponDiscountRupees(terms: CouponTerms, grossRupees: number): number {
  let off = 0;
  if (terms.kind === "PERCENT") {
    off = Math.floor((grossRupees * (terms.percent ?? 0)) / 100);
    if (terms.capRupees !== null) off = Math.min(off, terms.capRupees);
  } else {
    off = terms.amountRupees ?? 0;
  }
  return Math.max(0, Math.min(off, grossRupees - 1));
}

const IST = "Asia/Kolkata";

/** "1 Dec 2026" in Indian time (always "Sep", never "Sept"). */
function dateIn(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: IST,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}`;
}

/** 00:00:00.000 IST on "YYYY-MM-DD". */
export function istDayStart(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000+05:30`);
}

/** 23:59:59.999 IST on "YYYY-MM-DD". */
export function istDayEnd(ymd: string): Date {
  return new Date(`${ymd}T23:59:59.999+05:30`);
}

/** "2026-12-01": the calendar day of `d` in Indian time, for a date input. */
export function istYmd(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: IST, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** "1 Dec 2026" in Indian time, for the platform screens. */
export const couponDate = (d: Date): string => dateIn(d);

/** The words to show when a code can't be used, or null when it can. */
export function couponRefusal(
  c: CouponRecord | null,
  ctx: { now: Date; paidUses: number; usedByCompany: boolean },
): string | null {
  if (!c || !c.active) return "That code isn't valid.";
  if (ctx.now < c.validFrom) return `That code starts on ${dateIn(c.validFrom)}.`;
  if (c.validUntil && ctx.now > c.validUntil) return `That code expired on ${dateIn(c.validUntil)}.`;
  if (c.maxUses !== null && ctx.paidUses >= c.maxUses) return "That code has been fully used.";
  if (ctx.usedByCompany) return "Your company has already used that code.";
  return null;
}

/**
 * Has the company already got this code? True when one of its orders with
 * the code is paid, or still open (made within the order-reuse window, so
 * it could yet be paid). Pass only the company's orders with this coupon.
 */
export function companyHoldsCode(orders: Array<{ status: string; createdAt: Date }>, now: Date): boolean {
  const since = now.getTime() - ORDER_REUSE_MINUTES * 60 * 1000;
  return orders.some((o) => o.status === "PAID" || (o.status === "CREATED" && o.createdAt.getTime() >= since));
}

/**
 * What to say when the company's own orders with the code stand in the
 * way, or null when they don't. Decided at each step:
 *
 * - Apply (`countOpenOrders: false`): only paid orders count. An order
 *   opened and not paid (the Razorpay window closed) never blocks Apply.
 * - Pay (`countOpenOrders: true`, under the company's checkout lock): an
 *   open order with the code counts too, so two orders can't both carry it
 *   at once — except the order this exact purchase is about to reuse
 *   (`ignoreOrderIds`), so pressing Pay again isn't refused.
 *
 * A paid order means the code is used. An open one only means a payment
 * was started, so the words say that, and when the code frees up again:
 * once the newest open order is past the reuse window.
 */
export function companyCodeRefusal(
  orders: Array<{ id: string; status: string; createdAt: Date }>,
  now: Date,
  opts: { countOpenOrders: boolean; ignoreOrderIds?: string[] },
): string | null {
  const ignore = new Set(opts.ignoreOrderIds ?? []);
  const counted = orders.filter((o) => !ignore.has(o.id) && (opts.countOpenOrders || o.status === "PAID"));
  if (!companyHoldsCode(counted, now)) return null;
  if (counted.some((o) => o.status === "PAID")) return "Your company has already used that code.";
  const newest = Math.max(...counted.filter((o) => o.status === "CREATED").map((o) => o.createdAt.getTime()));
  const msLeft = newest + ORDER_REUSE_MINUTES * 60 * 1000 - now.getTime();
  const minutes = Math.max(1, Math.ceil(msLeft / (60 * 1000)));
  return `Your company started a payment with that code a few minutes ago. Complete it, or try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

/** One line for the platform list, e.g. "25% off, at most ₹2,000 · 1 Dec 2026–31 Dec 2026 · once per company". */
export function describeCoupon(c: CouponRecord): string {
  const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
  const what =
    c.kind === "PERCENT"
      ? `${c.percent}% off${c.capRupees !== null ? `, at most ${rupees(c.capRupees)}` : ""}`
      : `${rupees(c.amountRupees ?? 0)} off`;
  const when = c.validUntil
    ? `${dateIn(c.validFrom)}–${dateIn(c.validUntil)}`
    : `from ${dateIn(c.validFrom)}`;
  const parts = [what, when];
  if (c.maxUses !== null) parts.push(`first ${c.maxUses.toLocaleString("en-IN")} companies`);
  parts.push("once per company");
  return parts.join(" · ");
}

// Blank form fields arrive as "" — treat them as "not given".
const optionalInt = (min: number, max: number, what: string) =>
  z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? undefined : Number(v)),
    z
      .number({ message: `${what} must be a number.` })
      .int(`${what} must be a whole number.`)
      .min(min, `${what} must be at least ${min.toLocaleString("en-IN")}.`)
      .max(max, `${what} can't be more than ${max.toLocaleString("en-IN")}.`)
      .optional(),
  );

const ymd = (what: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, `Pick ${what}.`)
    .refine((s) => {
      // Round-trip so 2026-02-31 and 2026-13-01 are refused, not rolled over or Invalid.
      const d = new Date(`${s}T00:00:00.000Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
    }, `That isn't a real date. Pick ${what}.`);

export const couponInputSchema = z
  .object({
    code: z
      .string()
      .transform((s) => normaliseCouponCode(s))
      .refine((s): s is string => s !== null, "Use 3 to 20 letters, numbers or dashes, with no spaces."),
    description: z.string().trim().max(120, "Keep the description under 120 characters."),
    kind: z.enum(["PERCENT", "FIXED"], { message: "Choose percent or fixed amount." }),
    percent: optionalInt(1, 100, "Percent"),
    amountRupees: optionalInt(1, 1000000, "Amount"),
    capRupees: optionalInt(1, 1000000, "Cap"),
    validFrom: ymd("a start date"),
    validUntil: z.union([ymd("an end date"), z.literal("")]),
    maxUses: optionalInt(1, 100000, "Number of companies"),
    active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.kind === "PERCENT") {
      if (v.percent === undefined) bad("percent", "Enter the percent off, from 1 to 100.");
      if (v.amountRupees !== undefined) bad("amountRupees", "A percent coupon can't also have a fixed amount.");
    } else {
      if (v.amountRupees === undefined) bad("amountRupees", "Enter the rupees off.");
      if (v.percent !== undefined) bad("percent", "A fixed-amount coupon can't also have a percent.");
      if (v.capRupees !== undefined) bad("capRupees", "A cap only applies to percent coupons.");
    }
    if (v.validUntil !== "" && v.validUntil < v.validFrom) {
      bad("validUntil", "The last day can't be before the first day.");
    }
  });

/** What `couponInputSchema` produces, ready to store: blanks become null, dates become Indian day boundaries. */
export function couponRecordFromInput(p: z.output<typeof couponInputSchema>) {
  return {
    code: p.code,
    description: p.description,
    kind: p.kind,
    percent: p.percent ?? null,
    amountRupees: p.amountRupees ?? null,
    capRupees: p.capRupees ?? null,
    validFrom: istDayStart(p.validFrom),
    validUntil: p.validUntil === "" ? null : istDayEnd(p.validUntil),
    maxUses: p.maxUses ?? null,
    active: p.active,
  };
}
