import { describe, expect, it } from "vitest";
import {
  companyHoldsCode,
  companyUsedCode,
  couponDiscountRupees,
  couponInputSchema,
  couponRefusal,
  describeCoupon,
  istDayEnd,
  istDayStart,
  normaliseCouponCode,
  type CouponRecord,
  type CouponTerms,
} from "@/lib/billing/coupons";

const pct = (percent: number, capRupees: number | null = null): CouponTerms => ({
  code: "X",
  kind: "PERCENT",
  percent,
  amountRupees: null,
  capRupees,
});
const fixed = (amountRupees: number): CouponTerms => ({
  code: "X",
  kind: "FIXED",
  percent: null,
  amountRupees,
  capRupees: null,
});

const record = (over: Partial<CouponRecord> = {}): CouponRecord => ({
  ...pct(25),
  active: true,
  validFrom: istDayStart("2026-12-01"),
  validUntil: null,
  maxUses: null,
  ...over,
});
const ctx = (over: Partial<{ now: Date; paidUses: number; usedByCompany: boolean }> = {}) => ({
  now: new Date("2026-12-05T00:00:00Z"),
  paidUses: 0,
  usedByCompany: false,
  ...over,
});

describe("normaliseCouponCode", () => {
  it("trims and upper-cases", () => expect(normaliseCouponCode(" diwali25 ")).toBe("DIWALI25"));
  it("rejects too short", () => expect(normaliseCouponCode("ab")).toBeNull());
  it("rejects spaces inside", () => expect(normaliseCouponCode("BAD CODE")).toBeNull());
});

describe("couponDiscountRupees", () => {
  it("percent", () => expect(couponDiscountRupees(pct(25), 17449)).toBe(4362));
  it("percent with cap", () => expect(couponDiscountRupees(pct(25, 2000), 17449)).toBe(2000));
  it("fixed", () => expect(couponDiscountRupees(fixed(500), 1499)).toBe(500));
  it("fixed never takes the bill to zero", () => expect(couponDiscountRupees(fixed(5000), 1499)).toBe(1498));
  it("100% never takes the bill to zero", () => expect(couponDiscountRupees(pct(100), 1499)).toBe(1498));
});

describe("couponRefusal", () => {
  it("null coupon", () => expect(couponRefusal(null, ctx())).toBe("That code isn't valid."));
  it("inactive", () => expect(couponRefusal(record({ active: false }), ctx())).toBe("That code isn't valid."));
  it("not started", () =>
    expect(couponRefusal(record(), ctx({ now: new Date("2026-11-30T06:00:00Z") }))).toBe(
      "That code starts on 1 Dec 2026.",
    ));
  it("still valid at 23:30 IST on last day", () =>
    expect(
      couponRefusal(
        record({ validUntil: istDayEnd("2026-12-31") }),
        ctx({ now: new Date("2026-12-31T18:00:00Z") }),
      ),
    ).toBeNull());
  it("expired just after midnight IST", () =>
    expect(
      couponRefusal(
        record({ validUntil: istDayEnd("2026-12-31") }),
        ctx({ now: new Date("2026-12-31T18:30:01Z") }),
      ),
    ).toBe("That code expired on 31 Dec 2026."));
  it("fully used", () =>
    expect(couponRefusal(record({ maxUses: 100 }), ctx({ paidUses: 100 }))).toBe("That code has been fully used."));
  it("already used by company", () =>
    expect(couponRefusal(record(), ctx({ usedByCompany: true }))).toBe("Your company has already used that code."));
  it("usable", () => expect(couponRefusal(record(), ctx())).toBeNull());
  it("formats September as Sep", () =>
    expect(
      couponRefusal(record({ validFrom: istDayStart("2026-09-09") }), ctx({ now: new Date("2026-09-01T00:00:00Z") })),
    ).toBe("That code starts on 9 Sep 2026."));
});

describe("companyHoldsCode", () => {
  const NOW = new Date("2026-12-05T06:00:00Z");
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60 * 1000);
  it("no orders", () => expect(companyHoldsCode([], NOW)).toBe(false));
  it("an open order past the reuse window", () =>
    expect(companyHoldsCode([{ status: "CREATED", createdAt: ago(31) }], NOW)).toBe(false));
  it("an open order inside the reuse window", () =>
    expect(companyHoldsCode([{ status: "CREATED", createdAt: ago(10) }], NOW)).toBe(true));
  it("a paid order, however old", () =>
    expect(companyHoldsCode([{ status: "PAID", createdAt: ago(365 * 24 * 60) }], NOW)).toBe(true));
  it("a failed order", () => expect(companyHoldsCode([{ status: "FAILED", createdAt: ago(1) }], NOW)).toBe(false));
});

describe("companyUsedCode (which orders count against the code)", () => {
  const NOW = new Date("2026-12-05T06:00:00Z");
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60 * 1000);
  const open = { id: "open-1", status: "CREATED", createdAt: ago(5) };
  const paid = { id: "paid-1", status: "PAID", createdAt: ago(60 * 24 * 90) };

  it("Apply: an open, unpaid order never blocks the code", () =>
    expect(companyUsedCode([open], NOW, { countOpenOrders: false })).toBe(false));
  it("Apply: a paid order does", () =>
    expect(companyUsedCode([open, paid], NOW, { countOpenOrders: false })).toBe(true));
  it("Pay: another open order with the code blocks it", () =>
    expect(companyUsedCode([open], NOW, { countOpenOrders: true })).toBe(true));
  it("Pay: the order being reused for this same purchase doesn't", () =>
    expect(companyUsedCode([open], NOW, { countOpenOrders: true, ignoreOrderIds: ["open-1"] })).toBe(false));
  it("Pay: ignoring the reused order still sees a second open one", () =>
    expect(
      companyUsedCode([open, { ...open, id: "open-2" }], NOW, { countOpenOrders: true, ignoreOrderIds: ["open-1"] }),
    ).toBe(true));
  it("Pay: a paid order blocks it even when an open one is ignored", () =>
    expect(companyUsedCode([open, paid], NOW, { countOpenOrders: true, ignoreOrderIds: ["open-1"] })).toBe(true));
});

describe("IST day bounds", () => {
  it("start", () => expect(istDayStart("2026-12-01").toISOString()).toBe("2026-11-30T18:30:00.000Z"));
  it("end", () => expect(istDayEnd("2026-12-31").toISOString()).toBe("2026-12-31T18:29:59.999Z"));
});

describe("describeCoupon", () => {
  it("percent with cap, window and limit", () =>
    expect(
      describeCoupon(
        record({
          ...pct(25, 2000),
          validUntil: istDayEnd("2026-12-31"),
          maxUses: 100,
        }),
      ),
    ).toBe("25% off, at most ₹2,000 · 1 Dec 2026–31 Dec 2026 · first 100 companies · once per company"));
  it("fixed, open-ended", () =>
    expect(describeCoupon(record({ ...fixed(500) }))).toBe("₹500 off · from 1 Dec 2026 · once per company"));
});

describe("couponInputSchema", () => {
  const base = {
    code: "DIWALI25",
    description: "Festival offer",
    kind: "PERCENT",
    percent: 25,
    amountRupees: "",
    capRupees: "",
    validFrom: "2026-12-01",
    validUntil: "2026-12-31",
    maxUses: "",
    active: true,
  };
  it("accepts a good percent coupon", () => expect(couponInputSchema.safeParse(base).success).toBe(true));
  const pathsOf = (input: unknown) => {
    const r = couponInputSchema.safeParse(input);
    return r.success ? null : r.error.issues.map((x) => x.path.join("."));
  };
  it("rejects PERCENT without percent", () =>
    expect(pathsOf({ ...base, percent: "" })).toEqual(["percent"]));
  it("rejects validUntil before validFrom", () =>
    expect(pathsOf({ ...base, validUntil: "2026-11-01" })).toEqual(["validUntil"]));
  it("rejects FIXED with a cap", () =>
    expect(pathsOf({ ...base, kind: "FIXED", percent: "", amountRupees: 500, capRupees: 100 })).toEqual([
      "capRupees",
    ]));
  it("rejects a date that rolls over (31 Feb)", () =>
    expect(pathsOf({ ...base, validFrom: "2026-02-31" })).toEqual(["validFrom"]));
  it("rejects month 13", () => expect(pathsOf({ ...base, validUntil: "2026-13-01" })).toEqual(["validUntil"]));
  it("accepts a leap day", () =>
    expect(
      couponInputSchema.safeParse({ ...base, validFrom: "2028-02-29", validUntil: "2028-03-01" }).success,
    ).toBe(true));
});
