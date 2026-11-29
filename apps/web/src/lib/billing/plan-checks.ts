import { quote, type Cycle, type PlanPrice } from "./pricing";

/**
 * Sense checks for a plan's price list, shared by the Plans editor (shown
 * as you type) and savePlanAction (enforced). Pure, so they are tested
 * (src/tests/plan-checks.test.ts).
 */

export interface PlanRules extends PlanPrice {
  name: string;
  active: boolean;
  flagship: boolean;
}

/** Mistakes that would make the price list wrong on the website: saving is refused. */
export function planPriceProblems(p: PlanRules): string[] {
  const problems: string[] = [];
  if (p.priceAnnual < p.priceMonthly) {
    problems.push("The yearly base price is for the whole year, so it can't be less than one month's price");
  }
  if (p.extraEmployeeMonthly > 0 && p.extraEmployeeAnnual < p.extraEmployeeMonthly) {
    problems.push(
      p.extraEmployeeAnnual === 0
        ? "Set the yearly price per extra employee too, or extra employees would be free on yearly billing"
        : "The yearly price per extra employee is for the whole year, so it can't be less than one month's price",
    );
  }
  if (p.extraEmployeeMonthly === 0 && p.extraEmployeeAnnual > 0) {
    problems.push("Set the monthly price per extra employee too, or extra employees would be free on monthly billing");
  }
  if (p.flagship && !p.active) {
    problems.push("Only a plan offered to buyers can be highlighted as “Most popular”");
  }
  return problems;
}

/** Allowed, but worth a second look before saving. */
export function planPriceWarnings(p: PlanRules): string[] {
  const warnings: string[] = [];
  if (p.extraEmployeeMonthly === 0 && p.extraEmployeeAnnual === 0) {
    warnings.push(
      p.includedEmployees === 0
        ? "No price per employee: a company of any size pays only the base price."
        : `No price per extra employee: everyone above ${p.includedEmployees} is free.`,
    );
  }
  return warnings;
}

/** What a company with `employees` active employees pays for one cycle, in rupees before GST. */
export function priceAt(plan: PlanPrice, employees: number, cycle: Cycle): number {
  return quote({ plan, cycle, employees, sellerState: "", buyerState: "" }).subtotalPaise / 100;
}

/** Company sizes the Plans page prices at. */
export const PRICE_CHECK_SIZES = [10, 25, 50, 100, 200] as const;

export interface ComparablePlan extends PlanPrice {
  name: string;
  modules: string[];
}

/**
 * Plans that are never worth choosing: another plan on sale includes every
 * module this one does and costs no more for any company size from 1 to
 * `upTo` employees, monthly and yearly. Returns "X never costs less than Y,
 * with no module Y lacks" lines.
 */
export function neverWorthIt(plans: ComparablePlan[], upTo = 2000): string[] {
  const lines: string[] = [];
  for (const a of plans) {
    for (const b of plans) {
      if (a === b) continue;
      if (!a.modules.every((m) => b.modules.includes(m))) continue;
      let cheaperSomewhere = false;
      for (const cycle of ["MONTHLY", "ANNUAL"] as const) {
        for (let n = 1; n <= upTo && !cheaperSomewhere; n++) {
          if (priceAt(a, n, cycle) < priceAt(b, n, cycle)) cheaperSomewhere = true;
        }
      }
      if (!cheaperSomewhere) {
        const same = a.modules.length === b.modules.length;
        lines.push(
          `${a.name} never costs less than ${b.name} for any company size, and ${same ? "has the same modules" : `has no module ${b.name} lacks`}`,
        );
        break;
      }
    }
  }
  return lines;
}
