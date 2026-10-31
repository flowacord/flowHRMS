import { z } from "zod";

/**
 * The building blocks every FlowHRMS form, API route and app screen checks
 * input with — so the website, the mobile app and the server reject exactly
 * the same things, with the same words.
 *
 * Plain zod and plain character checks only; no regular expressions.
 */

const isDigit = (c: string) => c >= "0" && c <= "9";
/**
 * A letter in any script: one with upper and lower case (Latin, Greek, …),
 * or any other non-ASCII, non-space character — Hindi and most Indian
 * scripts have no case.
 */
const isLetter = (c: string) =>
  c.toLowerCase() !== c.toUpperCase() || (c.codePointAt(0)! > 127 && c.trim() !== "");
const allDigits = (s: string) => s.length > 0 && [...s].every(isDigit);

// ---------------------------------------------------------------- text

/** Required text, trimmed, between `min` and `max` characters. */
export function requiredText(label: string, min = 1, max = 200) {
  return z
    .string({ error: `Enter ${label}.` })
    .trim()
    .min(min, min <= 1 ? `Enter ${label}.` : `Enter ${label} (at least ${min} characters).`)
    .max(max, `Keep ${label} to ${max} characters or fewer.`);
}

/** Optional text: empty, null or missing becomes undefined; otherwise trimmed and capped. */
export function optionalText(label: string, max = 500) {
  return z
    .string()
    .trim()
    .max(max, `Keep ${label} to ${max} characters or fewer.`)
    .nullish()
    .transform((v) => (v ? v : undefined));
}

export const personName = requiredText("the name", 2, 120);

/** A record id (a UUID), with the message to show when it is missing. */
export function recordId(message = "Choose an option from the list.") {
  return z.uuid(message);
}

// ---------------------------------------------------------------- email

export const EMAIL_MAX = 254;

/** An email address, trimmed and lower-cased. */
export const email = z
  .string({ error: "Enter an email address." })
  .trim()
  .toLowerCase()
  .min(1, "Enter an email address.")
  .max(EMAIL_MAX, "That email address is too long.")
  .pipe(z.email("Enter a valid email address, like name@company.com."));

/** An email address that may be left empty (empty becomes undefined). */
export const optionalEmail = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(email.optional());

// ---------------------------------------------------------------- mobile (India)

/**
 * The 10-digit Indian mobile number in `raw`, or null.
 *
 * Accepts what people type — spaces, hyphens, dots and brackets, and a
 * +91, 91 or 0 in front — and nothing else. A mobile number in India is
 * 10 digits starting with 6, 7, 8 or 9.
 */
export function normaliseIndianMobile(raw: string): string | null {
  let s = [...raw.trim()].filter((c) => !" -.()".includes(c)).join("");
  if (s.startsWith("+")) {
    if (!s.startsWith("+91")) return null;
    s = s.slice(3);
  } else if (s.length === 12 && s.startsWith("91")) {
    s = s.slice(2);
  } else if (s.length === 11 && s.startsWith("0")) {
    s = s.slice(1);
  }
  if (s.length !== 10 || !allDigits(s) || !"6789".includes(s[0]!)) return null;
  return s;
}

export const INDIAN_MOBILE_MESSAGE = "Enter a 10-digit Indian mobile number starting with 6, 7, 8 or 9.";

/** An Indian mobile number; the output is the 10 digits ("9876543210"). */
export const indianMobile = z
  .string({ error: INDIAN_MOBILE_MESSAGE })
  .trim()
  .refine((v) => normaliseIndianMobile(v) !== null, INDIAN_MOBILE_MESSAGE)
  .transform((v) => normaliseIndianMobile(v)!);

/** The same, stored with its country code ("+919876543210"). */
export const indianMobileE164 = indianMobile.transform((v) => `+91${v}`);

/** An Indian mobile number that may be left empty (empty becomes undefined). */
export const optionalIndianMobile = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(indianMobile.optional());

/** The same, stored with its country code; empty becomes undefined. */
export const optionalIndianMobileE164 = optionalIndianMobile.transform((v) => (v ? `+91${v}` : undefined));

// ---------------------------------------------------------------- passwords

/** Supabase Auth accepts at most 72 characters for a new password. */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 72;

/**
 * The password typed to sign in. Only "not empty" and a sane cap: it is
 * checked against the account, and rules for new passwords must never lock
 * out someone whose password predates them. Sent exactly as typed.
 */
export const signInPassword = z
  .string({ error: "Enter your password." })
  .min(1, "Enter your password.")
  .max(200, "That password is too long.");

export const PASSWORD_RULE = `Use ${PASSWORD_MIN} to ${PASSWORD_MAX} characters, with at least one letter and one number.`;

/** A new password: 8–72 characters, at least one letter and one number. */
export const newPassword = z
  .string({ error: "Choose a password." })
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`)
  .refine((v) => [...v].some(isLetter), "Include at least one letter.")
  .refine((v) => [...v].some(isDigit), "Include at least one number.")
  .refine((v) => v.trim() === v, "Don't start or end the password with a space.");

// ---------------------------------------------------------------- places and dates

/** A latitude in degrees. */
export const latitude = z
  .number({ error: "Latitude must be a valid number between -90 and 90." })
  .min(-90, "Latitude must be a valid number between -90 and 90.")
  .max(90, "Latitude must be a valid number between -90 and 90.");

/** A longitude in degrees. */
export const longitude = z
  .number({ error: "Longitude must be a valid number between -180 and 180." })
  .min(-180, "Longitude must be a valid number between -180 and 180.")
  .max(180, "Longitude must be a valid number between -180 and 180.");

/** An Indian pincode: 6 digits, not starting with 0. */
export const pincode = z
  .string({ error: "Enter a 6-digit pincode." })
  .trim()
  .refine((v) => v.length === 6 && allDigits(v) && v[0] !== "0", "Enter a 6-digit pincode.");

/** A calendar date as YYYY-MM-DD that exists (no 31 February). */
export const isoDate = z
  .string({ error: "Choose a date." })
  .trim()
  .refine((v) => {
    const parts = v.split("-");
    if (parts.length !== 3) return false;
    const [y, m, d] = parts as [string, string, string];
    if (y.length !== 4 || m.length !== 2 || d.length !== 2 || !allDigits(y + m + d)) return false;
    const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
  }, "Choose a valid date.");

/** A date that may be left empty (empty becomes undefined). */
export const optionalIsoDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(isoDate.optional());

/** A time of day as HH:MM, 24-hour. */
export const timeOfDay = z
  .string({ error: "Choose a time." })
  .trim()
  .refine((v) => {
    const [h, m, extra] = v.split(":");
    if (extra !== undefined || h?.length !== 2 || m?.length !== 2 || !allDigits(h + m)) return false;
    return Number(h) <= 23 && Number(m) <= 59;
  }, "Choose a valid time.");

// ---------------------------------------------------------------- colours

/** True for a 6-digit hex colour with its #, like "#3B82F6". */
export function isHexColor(value: string): boolean {
  const v = value.trim();
  return v.length === 7 && v[0] === "#" && [...v.slice(1).toLowerCase()].every((c) => isDigit(c) || (c >= "a" && c <= "f"));
}

/** A 6-digit hex colour ("#3B82F6"); a missing # is added, the output is upper-case. */
export const hexColor = z
  .string({ error: "Enter a colour like #3B82F6." })
  .trim()
  .transform((v) => (v.startsWith("#") ? v : `#${v}`).toUpperCase())
  .refine(isHexColor, "Enter a 6-character colour code, like #3B82F6.");

/** First error per field, keyed by the field name — for showing next to inputs. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    out[key] ??= issue.message;
  }
  return out;
}
