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
