import { z } from "zod";
import { BLOOD_GROUPS, EMPLOYMENT_TYPES } from "./catalog";
import {
  indianMobileE164,
  optionalEmail,
  optionalIsoDate,
  optionalText,
  personName,
  recordId,
} from "./primitives";

/**
 * Employee records: adding a person and editing their profile.
 *
 * Mobile numbers come out with their country code ("+919876543210") —
 * that is how they are stored, so the same number typed two ways is
 * recognised as one person.
 */

const employeeCode = optionalText("the employee code", 40);
const optionalRecordId = z.uuid().nullable().optional();

/**
 * Add a person from the website (inviteEmployeeAction). Name, mobile and
 * designation are required; the email is what lets them sign in.
 */
export const inviteEmployeeSchema = z.object({
  displayName: personName,
  mobile: indianMobileE164,
  email: optionalEmail,
  employeeCode,
  departmentId: optionalRecordId,
  reportingToId: optionalRecordId,
  joinedOn: optionalIsoDate,
  employmentType: z.enum(EMPLOYMENT_TYPES),
  /** The designation decides both the job title and the access level. */
  designationId: recordId("Choose a designation."),
  branchId: optionalRecordId,
  shiftId: optionalRecordId,
  /** Uploaded by the browser to company-media/<tenant>/photos/ first. */
  photoPath: z.string().max(200).nullable().optional(),
  bloodGroup: z.enum(BLOOD_GROUPS).nullable().optional(),
});
export type InviteEmployeeInput = z.input<typeof inviteEmployeeSchema>;

/**
 * Add a person from the app (POST /api/v1/employees). As on the website the
 * email is optional (without one they are invited on WhatsApp and sign in
 * with their mobile); the mobile is required (every person has one, and it
 * is unique); the
 * department, designation and access level are named rather than chosen
 * by id, and the route looks them up within the company.
 */
export const addEmployeeSchema = z.object({
  name: personName,
  email: optionalEmail,
  mobile: indianMobileE164,
  department: optionalText("the department", 80),
  designation: optionalText("the designation", 120),
  role: optionalText("the access level", 60),
});
export type AddEmployeeInput = z.input<typeof addEmployeeSchema>;

/** Edit a person's employee record (saveEmployeeAction). */
export const employeeProfileSchema = z.object({
  membershipId: z.uuid(),
  displayName: personName,
  employeeCode,
  departmentId: optionalRecordId,
  bloodGroup: z.enum(BLOOD_GROUPS).nullable().optional(),
  joinedOn: optionalIsoDate,
  branchId: z.uuid().nullable(),
  shiftId: z.uuid().nullable(),
  reportingToId: z.uuid().nullable(),
  canCheckInAtAnyBranch: z.boolean(),
  // INVITED is only ever kept, never chosen: it is what someone is until
  // they accept their invitation.
  status: z.enum(["ACTIVE", "SUSPENDED", "DEACTIVATED", "INVITED"]),
  hasOwnWeeklyOff: z.boolean().optional(),
  weeklyOffDays: z
    .array(z.number().int().min(0).max(6))
    .max(6, "Leave them at least one working day in the week.")
    .optional(),
});
export type EmployeeProfileInput = z.input<typeof employeeProfileSchema>;

/** Move someone to another designation, with the reason on record. */
export const changeDesignationSchema = z.object({
  membershipId: z.uuid(),
  designationId: recordId("Choose a designation."),
  reason: optionalText("the reason", 500),
});
export type ChangeDesignationInput = z.input<typeof changeDesignationSchema>;
