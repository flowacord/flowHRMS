import { z } from "zod";
import { latitude, longitude, optionalText, recordId } from "./primitives";

/**
 * How a company is organised: departments, designations and locations
 * (branches). The website saves whole records; the app sends the fields
 * it shows, so its routes check the matching fields of the same schemas.
 */

// ---------------------------------------------------------------- departments

export const departmentSchema = z.object({
  id: z.uuid().optional(),
  name: z
    .string({ error: "Give the department a name." })
    .trim()
    .min(1, "Give the department a name.")
    .max(80, "Keep the department's name to 80 characters or fewer."),
  headId: z.uuid().nullable().optional(),
  isActive: z.boolean().default(true),
});
export type DepartmentInput = z.input<typeof departmentSchema>;

// ---------------------------------------------------------------- designations

export const designationSchema = z.object({
  id: z.uuid().optional(),
  name: z
    .string({ error: "Name the designation, e.g. Delivery Executive." })
    .trim()
    .min(2, "Name the designation, e.g. Delivery Executive.")
    .max(60, "Keep the designation to 60 characters or fewer."),
  roleId: recordId("Choose what this designation can access."),
});
export type DesignationInput = z.input<typeof designationSchema>;

// ---------------------------------------------------------------- locations

const branchName = z
  .string({ error: "Name the location." })
  .trim()
  .min(1, "Name the location.")
  .max(120, "Keep the name to 120 characters or fewer.");
const branchAddress = z.string().trim().max(300, "Keep the address to 300 characters or fewer.");
/** Null = inherit the tenant's permitted-area radius. */
const radiusM = z
  .number({ error: "The permitted area must be between 50 and 5000 metres." })
  .int("The permitted area must be between 50 and 5000 metres.")
  .min(50, "The permitted area must be between 50 and 5000 metres.")
  .max(5000, "The permitted area must be between 50 and 5000 metres.");

// Coordinates come as a pair: one without the other cannot be checked.
const coordinatesPaired = (v: { lat?: number | null; lng?: number | null }) => (v.lat == null) === (v.lng == null);
const COORDINATES_UNPAIRED = {
  message: "Give both latitude and longitude, or leave both blank.",
  path: ["lng"],
};

/** Add or edit a location on the website (saveBranchAction). */
export const branchSchema = z.object({
  branchId: z.uuid().optional(),
  name: branchName,
  address: branchAddress.optional(),
  lat: latitude.nullable(),
  lng: longitude.nullable(),
  radiusM: radiusM.nullable(),
  isActive: z.boolean(),
  /** Required when deactivating a location people are assigned to. */
  reason: z.string().trim().max(500, "Keep the reason to 500 characters or fewer.").optional(),
});
export type BranchInput = z.input<typeof branchSchema>;

/**
 * Correct a location from the app (PATCH /api/v1/attendance/branch). Every
 * field but the id may be left out to keep what is saved; an empty name
 * keeps the name, an empty address clears it.
 */
export const branchUpdateSchema = z
  .object({
    branchId: z.uuid("Choose a location."),
    name: optionalText("the name", 120),
    address: branchAddress.nullish().transform((v) => v ?? undefined),
    lat: latitude.nullish(),
    lng: longitude.nullish(),
    radiusM: radiusM.nullish(),
  })
  .refine(coordinatesPaired, COORDINATES_UNPAIRED);
export type BranchUpdateInput = z.input<typeof branchUpdateSchema>;
