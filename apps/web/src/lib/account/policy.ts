import { changePasswordSchema, PASSWORD_MAX, PASSWORD_MIN } from "@flowhrms/validation";

/**
 * Password-change rules. Pure, so the wording and the limits are tested
 * rather than discovered by the first owner who tries to change theirs.
 *
 * The rules themselves are @flowhrms/validation's changePasswordSchema —
 * the same new-password rule as the invitation and reset pages and the
 * app, stated once. The current password is only checked for being there:
 * it is proved by signing in with it, never held to the new rules.
 */

export const MIN_PASSWORD_LENGTH = PASSWORD_MIN;
export const MAX_PASSWORD_LENGTH = PASSWORD_MAX;

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export type PasswordChangeField = keyof PasswordChangeInput;

export interface PasswordChangeProblem {
  field: PasswordChangeField;
  message: string;
}

/**
 * First problem with the input, or null when it can be sent. Fields are
 * checked in order — current, new, confirmation — so the first problem
 * named is the real one.
 */
export function validatePasswordChange(
  input: PasswordChangeInput,
): PasswordChangeProblem | null {
  const result = changePasswordSchema.safeParse(input);
  if (result.success) return null;
  const order: PasswordChangeField[] = ["currentPassword", "newPassword", "confirmPassword"];
  const issues = result.error.issues;
  for (const field of order) {
    const issue = issues.find((i) => i.path[0] === field);
    if (issue) return { field, message: issue.message };
  }
  return { field: "newPassword", message: issues[0]?.message ?? "Check the new password." };
}

/**
 * Failed current-password checks are counted per person.
 *
 * Verifying the current password means asking Supabase to sign in with it,
 * and that request leaves from the server — so every company shares one
 * IP address in Supabase's own per-IP sign-in limit. Without a limit of
 * our own, one person guessing at a colleague's password could exhaust
 * that shared allowance for everybody. Five wrong answers in a quarter of
 * an hour is generous for a person and useless for a script.
 *
 * In memory, per process: the deployment is a single instance, and a
 * restart forgetting a few counters is an acceptable trade for not adding
 * a table. Documented in SECURITY-NOTES.md.
 */
export const MAX_FAILED_ATTEMPTS = 5;
export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

export class PasswordAttemptLimiter {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Seconds until this person may try again; 0 when they may try now. */
  retryAfterSeconds(userId: string): number {
    const entry = this.failures.get(userId);
    if (!entry) return 0;
    const t = this.now();
    if (t >= entry.resetAt) {
      this.failures.delete(userId);
      return 0;
    }
    if (entry.count < MAX_FAILED_ATTEMPTS) return 0;
    return Math.ceil((entry.resetAt - t) / 1000);
  }

  recordFailure(userId: string): void {
    const t = this.now();
    const entry = this.failures.get(userId);
    if (!entry || t >= entry.resetAt) {
      this.failures.set(userId, { count: 1, resetAt: t + ATTEMPT_WINDOW_MS });
      return;
    }
    entry.count += 1;
  }

  clear(userId: string): void {
    this.failures.delete(userId);
  }
}

/** "Try again in 12 minutes." — never "in 0 minutes". */
export function describeRetryWait(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Too many wrong attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}, or use "Forgot password" on the sign-in page.`;
}
