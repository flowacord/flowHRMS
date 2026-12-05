import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { logFailure } from "@/lib/security/log-failure";

/**
 * Fuzzy search by mobile number, for people allowed to look numbers up
 * (canSearchByMobile; the platform page for Flowacord admins). Numbers are
 * stored as +91 and 10 digits (users_phone_format).
 *
 * - Any way of typing works: "98765 43210", "+91-98765…", "(+91) 98765.43210",
 *   "098765…". Separators, the +91 country code and leading zeros are dropped.
 * - Two digits match the END of the number: the masked list shows the last
 *   two ("+91 XXXXXXXX45").
 * - Three or more digits match anywhere in the number.
 * - Seven or more digits also find numbers with ONE digit different (a typo),
 *   see oneDigitOffUserIds.
 */

/** The digits to search for, or null when the text isn't a number search. */
export function mobileSearchDigits(query: string): string | null {
  const typed = query.trim();
  if (!typed || !/^[+\d\s\-.()]+$/.test(typed)) return null;
  let digits = typed.replace(/\D/g, "");
  // "+91…" (with the plus), or a full 12-digit "91…", carries the country code.
  if ((typed.replace(/[\s\-.()]/g, "").startsWith("+91") || digits.length >= 12) && digits.startsWith("91")) {
    digits = digits.slice(2);
  }
  digits = digits.replace(/^0+/, "").slice(0, 10);
  return digits.length >= 2 ? digits : null;
}

/** The users.phone condition for those digits. */
export function mobileSearchUserWhere(digits: string): Prisma.UserWhereInput {
  return digits.length === 2 ? { phone: { endsWith: digits } } : { phone: { contains: digits } };
}

const ONE_OFF_MIN_DIGITS = 7;
const ONE_OFF_LIMIT = 50;

/**
 * LIKE patterns matching the digits with any one of them wrong: a "_"
 * wildcard at each position, e.g. 9876543 → %_876543%, %9_76543%, …
 * Empty below seven digits, where one wrong digit would match too many.
 */
export function oneDigitOffPatterns(digits: string): string[] {
  if (!/^\d+$/.test(digits) || digits.length < ONE_OFF_MIN_DIGITS) return [];
  return Array.from(digits, (_, i) => `%${digits.slice(0, i)}_${digits.slice(i + 1)}%`);
}

/**
 * Ids of the company's people whose number matches the digits with one
 * digit different. Prisma's `contains` escapes "_", so this is a raw query
 * (bound parameters only). Best effort: a failure returns [] and the exact
 * search still works.
 */
export async function oneDigitOffUserIds(
  db: { $queryRaw: <T>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T> },
  digits: string,
  tenantId: string | null,
): Promise<string[]> {
  const patterns = oneDigitOffPatterns(digits);
  if (!patterns.length) return [];
  try {
    const rows = tenantId
      ? await db.$queryRaw<{ id: string }[]>`
          SELECT u.id FROM users u
          WHERE u.phone LIKE ANY(${patterns}::text[])
            AND EXISTS (SELECT 1 FROM tenant_memberships m
                        WHERE m."userId" = u.id AND m."tenantId" = ${tenantId}::uuid)
          LIMIT ${ONE_OFF_LIMIT}`
      : await db.$queryRaw<{ id: string }[]>`
          SELECT u.id FROM users u
          WHERE u.phone LIKE ANY(${patterns}::text[])
          LIMIT ${ONE_OFF_LIMIT}`;
    return rows.map((r) => r.id);
  } catch (err) {
    logFailure("oneDigitOffUserIds", err);
    return [];
  }
}

/**
 * Everything a number search adds to a people search: the exact/partial
 * match, plus the one-digit-off ids when there are any. Empty when the text
 * isn't a number.
 */
export async function mobileSearchConditions(
  db: Parameters<typeof oneDigitOffUserIds>[0],
  query: string,
  tenantId: string | null,
): Promise<Prisma.UserWhereInput[]> {
  const digits = mobileSearchDigits(query);
  if (!digits) return [];
  const near = await oneDigitOffUserIds(db, digits, tenantId);
  return [mobileSearchUserWhere(digits), ...(near.length ? [{ id: { in: near } }] : [])];
}
