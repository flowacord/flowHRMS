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
 * - A full +91 number inside any other string is masked in place.
 */

const PHONE_KEY = /phone|mobile/i;
const FULL_NUMBER = /\+91[6-9][0-9]{9}/g;

export function maskAuditPhones(value: unknown): unknown {
  if (typeof value === "string") return value.replace(FULL_NUMBER, (m) => maskMobile(m));
  if (Array.isArray(value)) return value.map((v) => maskAuditPhones(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = PHONE_KEY.test(key) && typeof v === "string" ? maskMobile(v) : maskAuditPhones(v);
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
