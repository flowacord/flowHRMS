/**
 * How long a new company's free trial runs, in days (owner, 24 Nov 2026:
 * 7 days for everyone who signs up from now on). Companies already on the
 * platform keep the end date they have; Flowacord changes theirs one by one
 * from /platform/companies.
 *
 * The length actually given is the "Trial length" saved in
 * /platform/settings; this is what is used when nothing is saved, and what
 * the website and sign-up screens say. Keep the two the same.
 *
 * No imports: client components read it too.
 */
export const DEFAULT_TRIAL_DAYS = 7;
