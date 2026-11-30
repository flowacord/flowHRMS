import "server-only";

/**
 * Guessing coupon codes is limited per company, in memory (per server
 * process; same pattern as lib/signup/contact-check.ts).
 *
 * The rule: a company may have at most MAX_FAILED_COUPON_TRIES failed
 * look-ups in COUPON_TRIES_WINDOW_MS, on Apply and Pay together. Only a
 * look-up that finds no usable code counts (a code that doesn't exist, is
 * switched off, isn't a code at all, has expired, ...): that is what
 * guessing produces. Applying a good code, or pressing Pay again with it
 * (say after closing the Razorpay window), never uses up a try. While a
 * company is over the limit every look-up is refused, good code or not,
 * until its oldest failures are more than the window old.
 */
export const COUPON_TRIES_WINDOW_MS = 10 * 60 * 1000;
export const MAX_FAILED_COUPON_TRIES = 10;
export const TOO_MANY_COUPON_TRIES = "Too many tries. Wait a few minutes and try again.";

const failures = new Map<string, number[]>();

function recentFailures(key: string, now: number): number[] {
  const recent = (failures.get(key) ?? []).filter((t) => now - t < COUPON_TRIES_WINDOW_MS);
  if (recent.length) failures.set(key, recent);
  else failures.delete(key);
  return recent;
}

/** True when the company has used up its failed tries: refuse the look-up. */
export function couponTriesUsedUp(key: string, now: number = Date.now()): boolean {
  return recentFailures(key, now).length >= MAX_FAILED_COUPON_TRIES;
}

/** Count one look-up that found no usable code. */
export function noteFailedCouponTry(key: string, now: number = Date.now()): void {
  if (failures.size > 10_000) failures.clear();
  failures.set(key, [...recentFailures(key, now), now]);
}
