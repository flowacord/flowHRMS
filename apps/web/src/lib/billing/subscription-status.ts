import { accessState, GRACE_DAYS, isPaused, type AccessState } from "./pricing";

/**
 * A company's subscription as the Android app sees it — read from the
 * database, never decided by the app.
 *
 * Plans are bought on the website (/subscription, Razorpay). The app only
 * reads this and behaves accordingly: a paused company can open the
 * subscription screen and sign out, and every other API call answers
 * WORKSPACE_PAUSED (lib/auth/api-auth.ts) — so the rule lives in one place.
 */
export interface SubscriptionStatus {
  /** internal | trial | trial_ended | paid | grace | lapsed (pricing.ts AccessState). */
  state: AccessState["kind"];
  /** True when the company can do nothing but read this and sign out. */
  paused: boolean;
  plan: { key: string; name: string } | null;
  cycle: "MONTHLY" | "ANNUAL" | null;
  trialEndsAt: string | null;
  paidUntil: string | null;
  /** When access stops if nothing changes; null if it never does. */
  pausesAt: string | null;
  /** Whole days until the trial ends, the paid period ends, or grace ends. */
  daysLeft: number | null;
  graceDays: number;
  /** Owner and admins: they may see payments, and renew on the website. */
  canManageBilling: boolean;
  /** The newest payment, for those who may see billing; otherwise null. */
  lastPayment: {
    status: "CREATED" | "PAID" | "FAILED";
    planName: string;
    totalPaise: number;
    invoiceNumber: string | null;
    paidAt: string | null;
    /** Set when it failed or was held as a duplicate. */
    note: string | null;
  } | null;
  checkedAt: string;
}

export interface StatusInput {
  tenant: {
    plan: string;
    trialEndsAt: Date | null;
    paidUntil: Date | null;
    billingCycle: string | null;
    billingPlan: { key: string; name: string } | null;
  };
  lastPayment: {
    status: string;
    planName: string;
    totalPaise: number;
    invoiceNumber: string | null;
    paidAt: Date | null;
    failureReason: string | null;
  } | null;
  canManageBilling: boolean;
  now: Date;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function subscriptionStatus(input: StatusInput): SubscriptionStatus {
  const { tenant, now } = input;
  const access = accessState(tenant, now);

  let pausesAt: Date | null = null;
  let daysLeft: number | null = null;
  switch (access.kind) {
    case "trial":
      pausesAt = access.endsAt;
      daysLeft = access.daysLeft;
      break;
    case "trial_ended":
      pausesAt = access.endedAt;
      daysLeft = 0;
      break;
    case "paid":
      pausesAt = access.until ? new Date(access.until.getTime() + GRACE_DAYS * 86_400_000) : null;
      daysLeft = access.daysLeft;
      break;
    case "grace":
      pausesAt = access.pausesAt;
      daysLeft = access.daysLeft;
      break;
    case "lapsed":
      pausesAt = access.pausedAt;
      daysLeft = 0;
      break;
  }

  const p = input.lastPayment;
  const status = p?.status === "PAID" || p?.status === "FAILED" ? p.status : "CREATED";
  return {
    state: access.kind,
    paused: isPaused(access),
    plan: tenant.plan === "PAID" && tenant.billingPlan ? { key: tenant.billingPlan.key, name: tenant.billingPlan.name } : null,
    cycle: tenant.plan === "PAID" && (tenant.billingCycle === "MONTHLY" || tenant.billingCycle === "ANNUAL") ? tenant.billingCycle : null,
    trialEndsAt: tenant.plan === "TRIAL" ? iso(tenant.trialEndsAt) : null,
    paidUntil: tenant.plan === "PAID" ? iso(tenant.paidUntil) : null,
    pausesAt: iso(pausesAt),
    daysLeft,
    graceDays: GRACE_DAYS,
    canManageBilling: input.canManageBilling,
    lastPayment:
      input.canManageBilling && p
        ? {
            status,
            planName: p.planName,
            totalPaise: p.totalPaise,
            invoiceNumber: p.invoiceNumber,
            paidAt: iso(p.paidAt),
            note: p.failureReason,
          }
        : null,
    checkedAt: now.toISOString(),
  };
}
