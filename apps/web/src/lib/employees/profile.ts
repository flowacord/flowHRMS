import { BLOOD_GROUPS, type BloodGroup } from "@flowhrms/validation";

/** Blood groups offered on the employee form (printed on the ID card). */
export { BLOOD_GROUPS, type BloodGroup };

export function isBloodGroup(value: unknown): value is BloodGroup {
  return typeof value === "string" && (BLOOD_GROUPS as readonly string[]).includes(value);
}
