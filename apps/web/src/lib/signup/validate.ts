import type { z } from "zod";

/**
 * The trial sign-up rules. Pure: the form checks each step before moving
 * on, and the server checks everything again — the client's checks are a
 * courtesy, never the enforcement.
 *
 * The step schemas live in @flowhrms/validation (signup.ts), shared with
 * the app's sign-up and POST /api/v1/auth/sign-up.
 */
export {
  addressStep,
  companyStep,
  detailsStep,
  signupSchema,
  type SignupData,
  type SignupInput,
} from "@flowhrms/validation";

export type StepErrors = Partial<Record<string, string>>;

/** First error per field, for showing next to each input. */
export function stepErrors(schema: z.ZodTypeAny, values: unknown): StepErrors {
  const result = schema.safeParse(values);
  if (result.success) return {};
  const errors: StepErrors = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0] ?? "form");
    errors[field] ??= issue.message;
  }
  return errors;
}

/** Said on step 3 as soon as the field is filled, and again at the end if need be. */
export const EMAIL_TAKEN =
  "This email is already registered on FlowHRMS. Sign in instead, or use a different email.";
export const MOBILE_TAKEN =
  "This mobile number is already registered on FlowHRMS. Sign in instead, or use a different number.";

/** How many sign-ups the whole site accepts per hour, and per IP address. */
export const MAX_SIGNUPS_PER_HOUR = 30;
export const MAX_SIGNUPS_PER_IP_PER_HOUR = 5;

export function trialEndsAt(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000);
}

/** Whole days left in a trial; 0 on the last day, negative once ended. */
export function trialDaysLeft(endsAt: Date, now: Date): number {
  return Math.ceil((endsAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
}

export function trialExpired(
  tenant: { plan: string; trialEndsAt: Date | null },
  now: Date,
): boolean {
  return tenant.plan === "TRIAL" && tenant.trialEndsAt !== null && tenant.trialEndsAt <= now;
}
