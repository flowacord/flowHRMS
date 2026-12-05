import { email, normaliseIndianMobile } from "./primitives";

/**
 * Shared helpers for the mobile number as a person's identity: how it is
 * shown on screen, how a sign-in box reads what was typed, and which
 * countries the phone field offers.
 */

const E164_INDIAN_MOBILE = /^\+91[6-9][0-9]{9}$/;

/**
 * A stored Indian mobile number shown for a person to recognise: all but
 * the last two digits hidden ("+91 XXXXXXXX45"). Anything that is not a
 * valid +91 mobile, including null, empty or malformed input, shows
 * "Not set" — the input is never echoed back.
 */
export function maskMobile(phone: string | null | undefined): string {
  if (!phone || !E164_INDIAN_MOBILE.test(phone)) return "Not set";
  return `+91 XXXXXXXX${phone.slice(-2)}`;
}

export type SignInIdentifier =
  | { kind: "mobile"; phone: string }
  | { kind: "email"; email: string }
  | { kind: "invalid" };

/**
 * What the sign-in box was given: an email (trimmed, lower-cased), an
 * Indian mobile number (returned as "+91" plus 10 digits, however it was
 * typed), or invalid. Anything with an "@" is read as an email.
 */
export function parseSignInIdentifier(input: string): SignInIdentifier {
  const trimmed = input.trim();
  if (trimmed.includes("@")) {
    const parsed = email.safeParse(trimmed);
    return parsed.success ? { kind: "email", email: parsed.data } : { kind: "invalid" };
  }
  const digits = normaliseIndianMobile(trimmed);
  return digits ? { kind: "mobile", phone: `+91${digits}` } : { kind: "invalid" };
}

export type MobileCountry = { iso: string; dial: string; flag: string; name: string; enabled: boolean };

/**
 * Countries the phone field offers. Only India is enabled for now; the
 * others are listed so the picker shows them, but cannot be chosen yet.
 */
export const MOBILE_COUNTRIES: ReadonlyArray<MobileCountry> = [
  { iso: "IN", dial: "+91", flag: "🇮🇳", name: "India", enabled: true },
  { iso: "AE", dial: "+971", flag: "🇦🇪", name: "United Arab Emirates", enabled: false },
  { iso: "US", dial: "+1", flag: "🇺🇸", name: "United States", enabled: false },
  { iso: "GB", dial: "+44", flag: "🇬🇧", name: "United Kingdom", enabled: false },
  { iso: "NP", dial: "+977", flag: "🇳🇵", name: "Nepal", enabled: false },
  { iso: "BD", dial: "+880", flag: "🇧🇩", name: "Bangladesh", enabled: false },
];
