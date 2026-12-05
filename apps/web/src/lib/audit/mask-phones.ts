import { maskMobile } from "@flowhrms/validation";

/**
 * Phone numbers in audit rows, made safe to show. The "changed" row of a
 * number change keeps the full old and new numbers in its before/after (so
 * a mistake can be traced and undone); any screen that renders an audit
 * row's values passes them through here first (spec 2026-12-05-mobile-number
 * §6.4). Pure.
 *
 * - A value under a phone-like key ("phone", "oldPhone", "newPhone", …)
 *   becomes maskMobile(value), which never echoes what it cannot read.
 * - A phone number, however typed, inside any other string is masked in place.
 */

const PHONE_KEY = /phone|mobile/i;
/**
 * An Indian mobile number as people type it: optional +91 / 91 / 0 in front,
 * ten digits starting 6-9, with spaces, dashes or dots between them
 * ("+91 98765 43210", "9876543210", "098765-43210", "91 9876543210").
 */
const TYPED_NUMBER = /(?<![0-9])(?:\+?91[\s.-]*|0[\s.-]*)?[6-9](?:[\s.-]?[0-9]){9}(?![0-9])/g;

/** The masked form maskMobile produces ("+91 XXXXXXXX45"). */
const MASKED_FORM = /^\+91 X{8}\d{2}$/;

/**
 * maskMobile for a stored value that may already be masked: the masked form
 * is kept as it is (maskMobile alone turns anything that is not a full
 * number into "Not set"), so masking twice gives the same result.
 */
export function maskStoredPhone(value: string): string {
  return MASKED_FORM.test(value) ? value : maskMobile(value);
}

/** Free text with any phone number in it masked ("+91 XXXXXXXX10"). */
export function maskPhonesInText(text: string): string {
  return text.replace(TYPED_NUMBER, (found) => {
    const digits = found.replace(/[^0-9]/g, "");
    return maskMobile(`+91${digits.slice(-10)}`);
  });
}

export function maskAuditPhones(value: unknown): unknown {
  if (typeof value === "string") return maskPhonesInText(value);
  if (Array.isArray(value)) return value.map((v) => maskAuditPhones(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = PHONE_KEY.test(key) && typeof v === "string" ? maskStoredPhone(v) : maskAuditPhones(v);
    }
    return out;
  }
  return value;
}

function phoneOf(value: unknown): string | null {
  const phone = (value as { phone?: unknown } | null)?.phone;
  return typeof phone === "string" ? phone : null;
}

/** "+91 XXXXXXXX10 → +91 XXXXXXXX45" for a user.mobile_changed row; null for any other. */
export function mobileChangeSummary(action: string, before: unknown, after: unknown): string | null {
  if (action !== "user.mobile_changed") return null;
  return `${maskMobile(phoneOf(before))} → ${maskMobile(phoneOf(after))}`;
}
