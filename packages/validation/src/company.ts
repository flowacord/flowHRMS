import { z } from "zod";
import { TIMEZONES } from "./catalog";
import { pincode } from "./primitives";

/**
 * Company settings: the name and time zone (website, Settings) and the
 * brand and registration details the app edits (PUT /api/v1/settings).
 */

/** The company's name and time zone (saveCompanySettingsAction). */
export const companySettingsSchema = z.object({
  name: z
    .string({ error: "Give your company a name." })
    .trim()
    .min(1, "Give your company a name.")
    .max(160, "Keep the company's name to 160 characters or fewer."),
  timezone: z.enum(TIMEZONES, { error: "Choose a supported time zone." }),
});
export type CompanySettingsInput = z.input<typeof companySettingsSchema>;

/**
 * A detail that may be left out (undefined: keep what is saved) or sent
 * empty or null (cleared). Trimmed, and capped at `max` characters.
 */
const clearable = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep ${label} to ${max} characters or fewer.`)
    .nullish()
    .transform((v) => (v === null ? "" : v));

/**
 * The app's company profile (PUT /api/v1/settings). Every field is
 * optional: one left out keeps what is saved. An empty brand name keeps
 * the name; other empty details are cleared. The GSTIN is checked by the
 * route (billing rules), the pincode here.
 */
export const companyDetailsSchema = z.object({
  brandName: clearable("the brand name", 160),
  legalName: clearable("the legal name", 120),
  gstin: clearable("the GSTIN", 15).transform((v) => v?.toUpperCase()),
  address: clearable("the address", 300),
  city: clearable("the city", 80),
  state: clearable("the state", 80),
  pincode: z
    .string()
    .trim()
    .nullish()
    .transform((v) => (v === null ? "" : v))
    .pipe(z.union([z.literal(""), pincode]).optional()),
  country: clearable("the country", 80),
  industry: clearable("the industry", 80),
  timezone: z.enum(TIMEZONES, { error: "Choose a supported time zone." }).optional(),
  splashAnimationEnabled: z.boolean().optional(),
  /** Older app builds call it this. */
  showAnimation: z.boolean().optional(),
});
export type CompanyDetailsInput = z.input<typeof companyDetailsSchema>;
