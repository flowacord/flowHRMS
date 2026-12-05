import { MOBILE_COUNTRIES } from "@flowhrms/validation";

/**
 * The E.164 number a country code and the typed digits make, or null when
 * it is not (yet) a valid number: the country must be one that is enabled,
 * and the digits (spaces, dashes and dots ignored) must be exactly the ten
 * of an Indian mobile number. Only +91 is enabled today.
 */
export function mobileInputValue(dial: string, digits: string): string | null {
  const country = MOBILE_COUNTRIES.find((c) => c.dial === dial);
  if (!country || !country.enabled || country.dial !== "+91") return null;
  const national = digits.replace(/[\s\-.]/g, "");
  return /^[6-9][0-9]{9}$/.test(national) ? `+91${national}` : null;
}

/**
 * The country code and typed digits an E.164 number (or empty) seeds the
 * box with, so a remounted field shows what the form still holds.
 */
export function mobileInputSeed(e164: string | null | undefined): { dial: string; digits: string } {
  const fallback = MOBILE_COUNTRIES.find((c) => c.enabled)?.dial ?? "+91";
  if (!e164) return { dial: fallback, digits: "" };
  const country = MOBILE_COUNTRIES.filter((c) => e164.startsWith(c.dial)).sort((a, b) => b.dial.length - a.dial.length)[0];
  if (!country) return { dial: fallback, digits: "" };
  return { dial: country.dial, digits: e164.slice(country.dial.length).replace(/\D/g, "").slice(0, 10) };
}
