import { describe, expect, it } from "vitest";
import {
  anotherCompanyRefusal,
  COMPANY_SUSPENDED_MESSAGE,
  TRIAL_USED_CODE,
  TRIAL_USED_MESSAGE,
  type OwnedCompany,
} from "@/lib/signup/trial-eligibility";

const now = new Date("2026-11-29T06:00:00Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(now.getTime() + days * DAY);

const trial = (endsInDays: number, status = "ACTIVE"): OwnedCompany => ({ status, plan: "TRIAL", trialEndsAt: at(endsInDays), paidUntil: null });
const paid = (untilDays: number, status = "ACTIVE"): OwnedCompany => ({ status, plan: "PAID", trialEndsAt: null, paidUntil: at(untilDays) });
const internal = (status = "ACTIVE"): OwnedCompany => ({ status, plan: "INTERNAL", trialEndsAt: null, paidUntil: null });

describe("one free trial per person", () => {
  it("lets someone who owns no company start one (new person, or an employee elsewhere)", () => {
    expect(anotherCompanyRefusal([], now)).toBeNull();
  });

  it("refuses a second trial once the first has ended", () => {
    expect(anotherCompanyRefusal([trial(-3)], now)).toEqual({ code: TRIAL_USED_CODE, message: TRIAL_USED_MESSAGE });
  });

  it("refuses stacking a trial on a trial that is still running", () => {
    expect(anotherCompanyRefusal([trial(4)], now)?.message).toBe(TRIAL_USED_MESSAGE);
  });

  it("refuses anyone with a suspended company, even a paying customer", () => {
    expect(anotherCompanyRefusal([trial(-20, "SUSPENDED")], now)?.message).toBe(COMPANY_SUSPENDED_MESSAGE);
    expect(anotherCompanyRefusal([paid(30), trial(-20, "SUSPENDED")], now)?.message).toBe(COMPANY_SUSPENDED_MESSAGE);
  });

  it("lets a paying customer add a company, including in the grace week", () => {
    expect(anotherCompanyRefusal([paid(30)], now)).toBeNull();
    expect(anotherCompanyRefusal([paid(-3)], now)).toBeNull();
    expect(anotherCompanyRefusal([trial(-40), paid(30)], now)).toBeNull();
  });

  it("lets the owner of an internal company add one", () => {
    expect(anotherCompanyRefusal([internal()], now)).toBeNull();
  });

  it("refuses when the plan has lapsed past the grace week", () => {
    expect(anotherCompanyRefusal([paid(-30)], now)?.message).toBe(TRIAL_USED_MESSAGE);
  });

  it("counts a closed (archived) company as a trial used, and never as a paying customer", () => {
    expect(anotherCompanyRefusal([trial(-10, "ARCHIVED")], now)?.message).toBe(TRIAL_USED_MESSAGE);
    expect(anotherCompanyRefusal([paid(30, "ARCHIVED")], now)?.message).toBe(TRIAL_USED_MESSAGE);
  });
});
