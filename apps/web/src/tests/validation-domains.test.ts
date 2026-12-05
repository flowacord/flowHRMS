/**
 * @flowhrms/validation, area by area — the schemas the website's forms,
 * its server actions and the app's /api/v1 routes all parse with. Each gets
 * one input that must pass and a few that must not.
 */
import { describe, expect, it } from "vitest";
import {
  acceptInviteSchema,
  addEmployeeSchema,
  appLeaveRequestSchema,
  appSignUpSchema,
  branchSchema,
  branchUpdateSchema,
  companyDetailsSchema,
  companySettingsSchema,
  createTaskSchema,
  departmentSchema,
  designationSchema,
  employeeProfileSchema,
  fieldErrors,
  INDUSTRIES,
  inviteEmployeeSchema,
  leaveDecisionSchema,
  leaveRequestSchema,
  ownProfileSchema,
  taskDetailsSchema,
} from "@flowhrms/validation";

const ID = "6f1c3b0e-8a52-4d7e-9a3b-2f6c1d9e4a10";
const ID2 = "0b9d6a3c-1e2f-4a5b-8c7d-9e0f1a2b3c4d";
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => schema.safeParse(v).success;
const errorsOf = (schema: { safeParse: (v: unknown) => unknown }, v: unknown) => {
  const r = schema.safeParse(v) as { success: boolean; error?: Parameters<typeof fieldErrors>[0] };
  return r.success ? {} : fieldErrors(r.error!);
};

describe("sign-up (app)", () => {
  const good = {
    companyName: "Amit Book Depot",
    fullName: "Amit Kedia",
    email: " Amit@BookDepot.IN ",
    mobileNumber: "+91 98765 43210",
    password: "trial2026",
    teamSize: "11-25",
    industry: "Retail",
  };
  it("accepts a complete sign-up, normalising email and mobile", () => {
    const parsed = appSignUpSchema.parse(good);
    expect(parsed.email).toBe("amit@bookdepot.in");
    expect(parsed.mobileNumber).toBe("9876543210");
  });
  it("refuses a missing mobile", () => {
    expect(errorsOf(appSignUpSchema, { ...good, mobileNumber: "" }).mobileNumber).toMatch(/Indian mobile/);
    expect(errorsOf(appSignUpSchema, { ...good, mobileNumber: undefined }).mobileNumber).toMatch(/Indian mobile/);
  });
  it("refuses a weak password, a foreign mobile and a bad email", () => {
    expect(errorsOf(appSignUpSchema, { ...good, password: "password" }).password).toMatch(/number/);
    expect(errorsOf(appSignUpSchema, { ...good, mobileNumber: "+1 415 555 0100" }).mobileNumber).toMatch(/Indian mobile/);
    expect(ok(appSignUpSchema, { ...good, email: "amit@" })).toBe(false);
    expect(ok(appSignUpSchema, { ...good, companyName: "" })).toBe(false);
  });
});

describe("employees", () => {
  const invite = {
    displayName: "Ravi Kumar",
    mobile: "098765-43210",
    email: "",
    employmentType: "FULL_TIME",
    designationId: ID,
    joinedOn: "2026-08-10",
  };
  it("invite: stores the mobile with its country code, empty email allowed", () => {
    const parsed = inviteEmployeeSchema.parse(invite);
    expect(parsed.mobile).toBe("+919876543210");
    expect(parsed.email).toBeUndefined();
  });
  it("invite: refuses a landline, a bad date, a missing designation", () => {
    expect(ok(inviteEmployeeSchema, { ...invite, mobile: "0141 2223344" })).toBe(false);
    expect(errorsOf(inviteEmployeeSchema, { ...invite, joinedOn: "2026-02-30" }).joinedOn).toBeDefined();
    expect(errorsOf(inviteEmployeeSchema, { ...invite, designationId: "" }).designationId).toBe("Choose a designation.");
    expect(ok(inviteEmployeeSchema, { ...invite, email: "ravi@" })).toBe(false);
  });
  it("app add: needs a name and a mobile; the email is optional but must be valid", () => {
    expect(ok(addEmployeeSchema, { name: "Ravi Kumar", email: "Ravi@Shop.in" })).toBe(false);
    expect(ok(addEmployeeSchema, { name: "Ravi Kumar", email: "Ravi@Shop.in", mobile: "" })).toBe(false);
    expect(addEmployeeSchema.parse({ name: "Ravi Kumar", mobile: "9876543210" }).email).toBeUndefined();
    expect(addEmployeeSchema.parse({ name: "Ravi Kumar", email: "", mobile: "9876543210" }).email).toBeUndefined();
    expect(ok(addEmployeeSchema, { name: "Ravi Kumar", email: "ravi@", mobile: "9876543210" })).toBe(false);
    expect(addEmployeeSchema.parse({ name: "Ravi Kumar", email: "ravi@shop.in", mobile: "9876543210" }).mobile).toBe("+919876543210");
    expect(ok(addEmployeeSchema, { name: "Ravi Kumar" })).toBe(false);
    expect(ok(addEmployeeSchema, { name: "R", email: "ravi@shop.in" })).toBe(false);
    expect(ok(addEmployeeSchema, { name: "Ravi Kumar", email: "ravi@shop.in", mobile: "12345" })).toBe(false);
  });
  it("profile edit: real dates and at least one working day", () => {
    const base = {
      membershipId: ID,
      displayName: "Ravi Kumar",
      branchId: null,
      shiftId: null,
      reportingToId: null,
      canCheckInAtAnyBranch: false,
      status: "ACTIVE",
    };
    expect(ok(employeeProfileSchema, { ...base, joinedOn: "" })).toBe(true);
    expect(ok(employeeProfileSchema, { ...base, joinedOn: "10/08/2026" })).toBe(false);
    expect(ok(employeeProfileSchema, { ...base, weeklyOffDays: [0, 1, 2, 3, 4, 5, 6] })).toBe(false);
    expect(ok(employeeProfileSchema, { ...base, displayName: "  " })).toBe(false);
  });
});

describe("own profile", () => {
  it("keeps what is left out, clears an empty phone, stores +91", () => {
    expect(ownProfileSchema.parse({})).toEqual({ name: undefined, phone: undefined });
    expect(ownProfileSchema.parse({ phone: "" }).phone).toBeNull();
    expect(ownProfileSchema.parse({ phone: null }).phone).toBeNull();
    expect(ownProfileSchema.parse({ name: " Asha ", phone: "98765 43210" })).toEqual({ name: "Asha", phone: "+919876543210" });
  });
  it("refuses a foreign or short number and a one-letter name", () => {
    expect(ok(ownProfileSchema, { phone: "+44 7700 900123" })).toBe(false);
    expect(ok(ownProfileSchema, { phone: "98765" })).toBe(false);
    expect(ok(ownProfileSchema, { name: "A" })).toBe(false);
  });
});

describe("leave", () => {
  const good = { type: "FULL_DAY", startDate: "2026-11-02", endDate: "2026-11-03", reason: "Family function" };
  it("website request: accepts real dates in order with a reason", () => {
    expect(ok(leaveRequestSchema, good)).toBe(true);
  });
  it("website request: refuses dates out of order, impossible dates, no reason", () => {
    expect(errorsOf(leaveRequestSchema, { ...good, endDate: "2026-11-01" }).endDate).toMatch(/before the start/);
    expect(ok(leaveRequestSchema, { ...good, startDate: "2026-02-30" })).toBe(false);
    expect(errorsOf(leaveRequestSchema, { ...good, reason: " " }).reason).toMatch(/why/);
  });
  it("app request: the reason is optional but capped", () => {
    expect(ok(appLeaveRequestSchema, { leaveType: "Full Day", startDate: "2026-11-02", endDate: "2026-11-02", isHalfDay: false })).toBe(true);
    expect(ok(appLeaveRequestSchema, { startDate: "2026-11-02", endDate: "2026-11-02", reason: "x".repeat(501) })).toBe(false);
    expect(ok(appLeaveRequestSchema, { startDate: "2026-11-02" })).toBe(false);
    expect(ok(appLeaveRequestSchema, { startDate: "2026-11-03", endDate: "2026-11-02" })).toBe(false);
  });
  it("decision: a known decision on a request id", () => {
    expect(ok(leaveDecisionSchema, { requestId: ID, decision: "APPROVED", paid: true })).toBe(true);
    expect(ok(leaveDecisionSchema, { requestId: "abc", decision: "APPROVED" })).toBe(false);
    expect(ok(leaveDecisionSchema, { requestId: ID, decision: "MAYBE" })).toBe(false);
  });
});

describe("tasks", () => {
  const good = { title: "Deliver to Sharma Traders", assigneeId: ID, priority: "HIGH", proofRequirement: "PHOTO", dueDate: "" };
  it("accepts a task, an empty due date becomes none", () => {
    expect(createTaskSchema.parse(good).dueDate).toBeUndefined();
  });
  it("refuses no title, no assignee, a bad due date", () => {
    expect(errorsOf(createTaskSchema, { ...good, title: "" }).title).toBe("Give the task a title.");
    expect(errorsOf(createTaskSchema, { ...good, assigneeId: "" }).assigneeId).toBe("Choose who this is for.");
    expect(ok(createTaskSchema, { ...good, dueDate: "12-08-2026" })).toBe(false);
    expect(ok(taskDetailsSchema, { title: "x".repeat(201) })).toBe(false);
  });
});

describe("organisation", () => {
  it("departments and designations: named within limits", () => {
    expect(ok(departmentSchema, { name: "Sales" })).toBe(true);
    expect(ok(departmentSchema, { name: " " })).toBe(false);
    expect(ok(departmentSchema, { name: "x".repeat(81) })).toBe(false);
    expect(ok(designationSchema, { name: "Delivery Executive", roleId: ID2 })).toBe(true);
    expect(ok(designationSchema, { name: "D", roleId: ID2 })).toBe(false);
    expect(ok(designationSchema, { name: "Driver" })).toBe(false);
  });
  it("locations: coordinates in range, radius 50–5000 m", () => {
    const branch = { name: "Jaipur shop", lat: 26.9, lng: 75.8, radiusM: 200, isActive: true };
    expect(ok(branchSchema, branch)).toBe(true);
    expect(ok(branchSchema, { ...branch, lat: 91 })).toBe(false);
    expect(ok(branchSchema, { ...branch, radiusM: 20 })).toBe(false);
  });
  it("app location update: coordinates come as a pair", () => {
    expect(ok(branchUpdateSchema, { branchId: ID, lat: 26.9, lng: 75.8 })).toBe(true);
    expect(ok(branchUpdateSchema, { branchId: ID, name: "", address: null })).toBe(true);
    expect(errorsOf(branchUpdateSchema, { branchId: ID, lat: 26.9 }).lng).toMatch(/both/);
    expect(ok(branchUpdateSchema, { branchId: "x" })).toBe(false);
  });
});

describe("company", () => {
  it("name and time zone", () => {
    expect(ok(companySettingsSchema, { name: "Amit Book Depot", timezone: "Asia/Kolkata" })).toBe(true);
    expect(ok(companySettingsSchema, { name: "", timezone: "Asia/Kolkata" })).toBe(false);
    expect(ok(companySettingsSchema, { name: "Amit", timezone: "Mars/Olympus" })).toBe(false);
  });
  it("app details: optional fields, a real pincode, empty clears", () => {
    const parsed = companyDetailsSchema.parse({ brandName: "Amit Books", pincode: "302001", gstin: "08abcde1234f1z5", city: null });
    expect(parsed.pincode).toBe("302001");
    expect(parsed.gstin).toBe("08ABCDE1234F1Z5");
    expect(parsed.city).toBe("");
    expect(companyDetailsSchema.parse({ pincode: "" }).pincode).toBe("");
    expect(companyDetailsSchema.parse({}).pincode).toBeUndefined();
    expect(ok(companyDetailsSchema, { pincode: "02001" })).toBe(false);
    expect(ok(companyDetailsSchema, { timezone: "" })).toBe(false);
    expect(ok(companyDetailsSchema, { address: "x".repeat(301) })).toBe(false);
  });
});

describe("invitation", () => {
  const token = "t".repeat(32);
  it("accepts a strong password, or none for someone already signed in", () => {
    expect(ok(acceptInviteSchema, { token, password: "welcome2026" })).toBe(true);
    expect(ok(acceptInviteSchema, { token })).toBe(true);
  });
  it("holds a password, when sent, to the new-password rules", () => {
    expect(ok(acceptInviteSchema, { token, password: "welcome" })).toBe(false);
    expect(ok(acceptInviteSchema, { token, password: "welcomeall" })).toBe(false);
    expect(ok(acceptInviteSchema, { token: "short", password: "welcome2026" })).toBe(false);
  });
});

describe("shared option lists", () => {
  it("the web's sign-up catalogue is the package's", async () => {
    const web = await import("@/lib/signup/catalog");
    expect(web.INDUSTRIES).toBe(INDUSTRIES);
  });
});
