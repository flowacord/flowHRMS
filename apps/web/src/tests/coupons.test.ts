import { describe, expect, it } from "vitest";
import {
  companyHoldsCode,
  companyCodeRefusal,
  couponDiscountRupees,
  couponInputSchema,
  couponRecordFromInput,
  couponRefusal,
  describeCoupon,
  istDayEnd,
  istDayStart,
  istYmd,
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

describe("companyCodeRefusal (which of the company's orders count against the code)", () => {
  const NOW = new Date("2026-12-05T06:00:00Z");
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60 * 1000);
  const open = { id: "open-1", status: "CREATED", createdAt: ago(5) };
  const paid = { id: "paid-1", status: "PAID", createdAt: ago(60 * 24 * 90) };
  const USED = "Your company has already used that code.";
  const started = (n: number) =>
    `Your company started a payment with that code a few minutes ago. Complete it, or try again in ${n} ${n === 1 ? "minute" : "minutes"}.`;

  it("no orders", () => expect(companyCodeRefusal([], NOW, { countOpenOrders: true })).toBeNull());
  it("Apply: an open, unpaid order never blocks the code", () =>
    expect(companyCodeRefusal([open], NOW, { countOpenOrders: false })).toBeNull());
  it("Apply: a paid order does", () =>
    expect(companyCodeRefusal([open, paid], NOW, { countOpenOrders: false })).toBe(USED));
  it("Pay: another open order with the code blocks it, saying when to try again", () =>
    expect(companyCodeRefusal([open], NOW, { countOpenOrders: true })).toBe(started(25)));
  it("Pay: the order being reused for this same purchase doesn't", () =>
    expect(companyCodeRefusal([open], NOW, { countOpenOrders: true, ignoreOrderIds: ["open-1"] })).toBeNull());
  it("Pay: ignoring the reused order still sees a second open one", () =>
    expect(
      companyCodeRefusal([open, { ...open, id: "open-2" }], NOW, { countOpenOrders: true, ignoreOrderIds: ["open-1"] }),
    ).toBe(started(25)));
  it("Pay: a paid order says 'already used', even with an open one too", () =>
    expect(companyCodeRefusal([open, paid], NOW, { countOpenOrders: true })).toBe(USED));
  it("Pay: a paid order blocks it even when the open one is ignored", () =>
    expect(companyCodeRefusal([open, paid], NOW, { countOpenOrders: true, ignoreOrderIds: ["open-1"] })).toBe(USED));
  it("Pay: an open order past the reuse window doesn't block", () =>
    expect(companyCodeRefusal([{ ...open, createdAt: ago(31) }], NOW, { countOpenOrders: true })).toBeNull());
  it("Pay: failed orders don't block", () =>
    expect(companyCodeRefusal([{ ...open, status: "FAILED" }], NOW, { countOpenOrders: true })).toBeNull());
  it("minutes count from the newest open order, rounded up", () =>
    expect(
      companyCodeRefusal(
        [{ ...open, createdAt: ago(20) }, { ...open, id: "open-2", createdAt: new Date(NOW.getTime() - 9.5 * 60 * 1000) }],
        NOW,
        { countOpenOrders: true },
      ),
    ).toBe(started(21)));
  it("says 'minutes' for more than one, 'minute' for one", () => {
    expect(companyCodeRefusal([{ ...open, createdAt: ago(28) }], NOW, { countOpenOrders: true })).toMatch(
      /try again in 2 minutes\.$/,
    );
    expect(companyCodeRefusal([{ ...open, createdAt: ago(29.5) }], NOW, { countOpenOrders: true })).toMatch(
      /try again in 1 minute\.$/,
    );
  });
  it("at least 1 minute, even at the very end of the window", () => {
    const lastSecond = new Date(NOW.getTime() - (30 * 60 - 1) * 1000);
    expect(companyCodeRefusal([{ ...open, createdAt: lastSecond }], NOW, { countOpenOrders: true })).toBe(started(1));
    expect(companyCodeRefusal([{ ...open, createdAt: ago(30) }], NOW, { countOpenOrders: true })).toBe(started(1));
  });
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

describe("couponRecordFromInput", () => {
  const parse = (o: object) =>
    couponInputSchema.parse({
      code: " spring25 ",
      description: "Spring offer",
      kind: "PERCENT",
      percent: "25",
      amountRupees: "",
      capRupees: "2000",
      validFrom: "2026-12-01",
      validUntil: "",
      maxUses: "",
      active: true,
      ...o,
    });
  it("stores an upper-case code, IST day start, and null for blanks", () => {
    const r = couponRecordFromInput(parse({}));
    expect(r).toEqual({
      code: "SPRING25",
      description: "Spring offer",
      kind: "PERCENT",
      percent: 25,
      amountRupees: null,
      capRupees: 2000,
      validFrom: istDayStart("2026-12-01"),
      validUntil: null,
      maxUses: null,
      active: true,
    });
  });
  it("ends the last day at the end of the Indian day", () => {
    const r = couponRecordFromInput(parse({ validUntil: "2026-12-31", maxUses: "50" }));
    expect(r.validUntil).toEqual(istDayEnd("2026-12-31"));
    expect(r.maxUses).toBe(50);
  });
  it("maps a fixed coupon", () => {
    const r = couponRecordFromInput(parse({ kind: "FIXED", percent: "", capRupees: "", amountRupees: "500" }));
    expect([r.percent, r.amountRupees, r.capRupees]).toEqual([null, 500, null]);
  });
});

describe("istYmd", () => {
  it("gives the Indian calendar day, round-tripping the day boundaries", () => {
    expect(istYmd(istDayStart("2026-12-01"))).toBe("2026-12-01");
    expect(istYmd(istDayEnd("2026-12-31"))).toBe("2026-12-31");
  });
});
