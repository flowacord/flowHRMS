import { describe, expect, it } from "vitest";
import {
  neverWorthIt,
  planPriceProblems,
  planPriceWarnings,
  priceAt,
  type PlanRules,
} from "@/lib/billing/plan-checks";

const core: PlanRules = {
  name: "CORE",
  priceMonthly: 1499,
  priceAnnual: 14990,
  includedEmployees: 25,
  extraEmployeeMonthly: 49,
  extraEmployeeAnnual: 490,
  active: true,
  flagship: false,
};

describe("plan price problems", () => {
  it("accepts a sensible plan", () => {
    expect(planPriceProblems(core)).toEqual([]);
    expect(planPriceWarnings(core)).toEqual([]);
  });

  it("refuses a yearly price below one month's (the old per-employee prices: ₹49/month, ₹39/year)", () => {
    expect(planPriceProblems({ ...core, priceMonthly: 49, priceAnnual: 39 })[0]).toMatch(/whole year/);
  });

  it("refuses extra employees that would be free on one of the two cycles", () => {
    expect(planPriceProblems({ ...core, extraEmployeeAnnual: 0 })[0]).toMatch(/free on yearly/);
    expect(planPriceProblems({ ...core, extraEmployeeMonthly: 0, extraEmployeeAnnual: 490 })[0]).toMatch(/free on monthly/);
    expect(planPriceProblems({ ...core, extraEmployeeAnnual: 40 })[0]).toMatch(/whole year/);
  });

  it("refuses “Most popular” on a plan not offered to buyers", () => {
    expect(planPriceProblems({ ...core, active: false, flagship: true })[0]).toMatch(/offered to buyers/);
  });

  it("warns, without refusing, when the price never grows with employees", () => {
    const flat = { ...core, extraEmployeeMonthly: 0, extraEmployeeAnnual: 0 };
    expect(planPriceProblems(flat)).toEqual([]);
    expect(planPriceWarnings(flat)[0]).toMatch(/above 25 is free/);
    expect(planPriceWarnings({ ...flat, includedEmployees: 0 })[0]).toMatch(/any size/);
  });
});

describe("what a company pays", () => {
  it("is the base price up to the included employees, then the extra rate", () => {
    expect(priceAt(core, 10, "MONTHLY")).toBe(1499);
    expect(priceAt(core, 25, "MONTHLY")).toBe(1499);
    expect(priceAt(core, 26, "MONTHLY")).toBe(1548);
    expect(priceAt(core, 100, "ANNUAL")).toBe(14990 + 75 * 490);
  });
});

describe("plans never worth choosing", () => {
  const starterSet = ["EMPLOYEES", "ATTENDANCE", "LEAVE", "DAILY_REPORTING"];
  const pro = { ...core, name: "PRO", priceMonthly: 2999, priceAnnual: 29990, includedEmployees: 50, extraEmployeeMonthly: 59, extraEmployeeAnnual: 590 };
  const business = { ...core, name: "BUSINESS", priceMonthly: 6999, priceAnnual: 69990, includedEmployees: 100 };

  it("flags dearer plans with the same modules (today's live CORE, PRO, BUSINESS)", () => {
    const lines = neverWorthIt([
      { ...core, modules: starterSet },
      { ...pro, modules: starterSet },
      { ...business, modules: starterSet },
    ]);
    expect(lines).toEqual([
      "PRO never costs less than CORE for any company size, and has the same modules",
      "BUSINESS never costs less than CORE for any company size, and has the same modules",
    ]);
  });

  it("says nothing once the dearer plan has a module the cheaper one lacks", () => {
    expect(
      neverWorthIt([
        { ...core, modules: starterSet },
        { ...pro, modules: [...starterSet, "PAYROLL"] },
      ]),
    ).toEqual([]);
  });

  it("says nothing when the bigger plan becomes cheaper for bigger companies", () => {
    const big = { ...core, name: "BIG", priceMonthly: 3000, priceAnnual: 30000, includedEmployees: 100, extraEmployeeMonthly: 10, extraEmployeeAnnual: 100 };
    expect(neverWorthIt([{ ...core, modules: starterSet }, { ...big, modules: starterSet }])).toEqual([]);
  });
});
