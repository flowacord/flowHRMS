import type { PrismaClient } from "@/generated/prisma/client";
import { accessState } from "@/lib/billing/pricing";

/**
 * One free trial per person (owner, 29 Nov 2026).
 *
 * The website sign-up (/start) already refuses an email or mobile number
 * that is registered. But a signed-in person could add company after company
 * — on the web (/onboarding?add=1), in the app (POST /api/v1/tenants), or by
 * signing up again in the app as themselves — and each new company got a
 * fresh trial, even after their own trial had ended or Flowacord had
 * suspended their company. This decides, from the companies the person owns:
 *
 * - any of them suspended → refused (Flowacord decides; write to us);
 * - any of them active and paying (paid, in its grace week) or internal
 *   → allowed: a customer adding a company;
 * - otherwise, owning any company at all (a trial running or ended, a lapsed
 *   plan, a closed account) → refused: the free trial has been used;
 * - owning none (a new person, or an employee somewhere) → allowed.
 *
 * Companies Flowacord creates from /platform never pass through here.
 * Existing companies are never changed by it.
 */

export const TRIAL_USED_CODE = "TRIAL_ALREADY_USED";

export const TRIAL_USED_MESSAGE =
  "Your free trial has been used. To add another company, choose a plan or write to help@flowacord.com.";

export const COMPANY_SUSPENDED_MESSAGE =
  "One of your companies is suspended, so another company can't be added from here. Please write to help@flowacord.com.";

export interface OwnedCompany {
  status: string;
  plan: string;
  trialEndsAt: Date | null;
  paidUntil: Date | null;
}

export type CompanyRefusal = { code: typeof TRIAL_USED_CODE; message: string };

/** Pure: why this person may not start another company themselves, or null. */
export function anotherCompanyRefusal(owned: OwnedCompany[], now: Date): CompanyRefusal | null {
  if (owned.some((c) => c.status === "SUSPENDED")) {
    return { code: TRIAL_USED_CODE, message: COMPANY_SUSPENDED_MESSAGE };
  }
  const customer = owned.some((c) => {
    if (c.status !== "ACTIVE") return false;
    const kind = accessState(c, now).kind;
    return kind === "paid" || kind === "grace" || kind === "internal";
  });
  if (customer) return null;
  if (owned.length > 0) return { code: TRIAL_USED_CODE, message: TRIAL_USED_MESSAGE };
  return null;
}

/** The companies this person owns, whatever state they are in. */
export async function ownedCompanies(db: PrismaClient, userId: string): Promise<OwnedCompany[]> {
  const rows = await db.tenantMembership.findMany({
    // A removed owner (DEACTIVATED) no longer owns the company; Flowacord
    // support members are not owners.
    where: { userId, status: { in: ["ACTIVE", "INVITED", "SUSPENDED"] }, role: { key: "OWNER" } },
    select: { tenant: { select: { status: true, plan: true, trialEndsAt: true, paidUntil: true } } },
  });
  return rows.map((r) => r.tenant);
}

export async function checkAnotherCompany(
  db: PrismaClient,
  userId: string,
  now: Date = new Date(),
): Promise<CompanyRefusal | null> {
  return anotherCompanyRefusal(await ownedCompanies(db, userId), now);
}
