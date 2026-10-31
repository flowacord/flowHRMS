import { z } from "zod";
import { normaliseIndianMobile, INDIAN_MOBILE_MESSAGE, personName } from "./primitives";

/**
 * A person editing their own details (the app's Account screen,
 * PUT /api/v1/account). Only what is sent changes.
 *
 * - `name`: left out or empty keeps the saved name.
 * - `phone`: left out keeps the saved number; empty or null removes it;
 *   anything else must be an Indian mobile, stored as "+91XXXXXXXXXX".
 *   (A route may let the exact saved number through unchanged, so a
 *   number saved before this rule is not refused when it is sent back.)
 */
export const ownProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(personName.optional()),
  phone: z
    .string({ error: INDIAN_MOBILE_MESSAGE })
    .trim()
    .nullish()
    .refine((v) => !v || normaliseIndianMobile(v) !== null, INDIAN_MOBILE_MESSAGE)
    .transform((v) => (v === undefined ? undefined : v ? `+91${normaliseIndianMobile(v)}` : null)),
});
export type OwnProfileInput = z.input<typeof ownProfileSchema>;
