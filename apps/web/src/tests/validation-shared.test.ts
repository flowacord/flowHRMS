/**
 * @flowhrms/validation — the shared rules the website, the app and the API
 * all check input with. Each rule is exercised with what people really type.
 */
import { describe, expect, it } from "vitest";
import {
  changePasswordSchema,
  email,
  fieldErrors,
  hexColor,
  indianMobile,
  isHexColor,
  indianMobileE164,
  isoDate,
  newPassword,
  normaliseIndianMobile,
  optionalEmail,
  optionalIndianMobile,
  pincode,
  setPasswordSchema,
  signInSchema,
  timeOfDay,
} from "@flowhrms/validation";

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => schema.safeParse(v).success;

describe("email", () => {
  it("accepts an address and trims and lower-cases it", () => {
    expect(email.parse("  Ravi.Kumar@Example.IN ")).toBe("ravi.kumar@example.in");
  });
  it("refuses what is not an address", () => {
    for (const v of ["", "ravi", "ravi@", "@example.com", "ravi@example", "ravi kumar@example.com"]) {
      expect(ok(email, v), v).toBe(false);
    }
  });
  it("lets an optional email be left empty", () => {
    expect(optionalEmail.parse("")).toBeUndefined();
    expect(optionalEmail.parse(undefined)).toBeUndefined();
    expect(ok(optionalEmail, "nope")).toBe(false);
  });
});

describe("Indian mobile number", () => {
  it("accepts the ways people write one, and keeps the 10 digits", () => {
    for (const v of ["9876543210", "+91 98765 43210", "+919876543210", "919876543210", "09876543210", "98765-43210", "(98765) 43210"]) {
      expect(indianMobile.parse(v), v).toBe("9876543210");
    }
    expect(indianMobileE164.parse("98765 43210")).toBe("+919876543210");
  });
  it("refuses numbers that are not Indian mobiles", () => {
    for (const v of ["", "5876543210", "0987654321", "987654321", "98765432100", "+1 415 555 0100", "+9198765abc0", "98765/43210", "1234567890"]) {
      expect(normaliseIndianMobile(v), v).toBeNull();
      expect(ok(indianMobile, v), v).toBe(false);
    }
  });
  it("lets an optional mobile be left empty", () => {
    expect(optionalIndianMobile.parse("")).toBeUndefined();
    expect(optionalIndianMobile.parse(" 9876543210 ")).toBe("9876543210");
    expect(ok(optionalIndianMobile, "12345")).toBe(false);
  });
});

describe("passwords", () => {
  it("asks only for something when signing in, so older passwords still work", () => {
    expect(ok(signInSchema, { email: "a@b.co", password: "short" })).toBe(true);
    expect(ok(signInSchema, { email: "a@b.co", password: "" })).toBe(false);
    expect(signInSchema.parse({ email: "a@b.co", password: " spaced " }).password).toBe(" spaced ");
  });
  it("needs 8–72 characters with a letter and a number for a new one", () => {
    expect(ok(newPassword, "abcd1234")).toBe(true);
    expect(ok(newPassword, "abc123")).toBe(false); // too short
    expect(ok(newPassword, "abcdefgh")).toBe(false); // no number
    expect(ok(newPassword, "12345678")).toBe(false); // no letter
    expect(ok(newPassword, " abcd1234")).toBe(false); // leading space
    expect(ok(newPassword, `a1${"x".repeat(71)}`)).toBe(false); // 73 characters
    expect(ok(newPassword, "पासवर्ड1234")).toBe(true); // letters in any script
  });
  it("checks the two copies match when setting a password", () => {
    expect(ok(setPasswordSchema, { password: "abcd1234", confirmPassword: "abcd1234" })).toBe(true);
    const r = setPasswordSchema.safeParse({ password: "abcd1234", confirmPassword: "abcd1235" });
    expect(r.success).toBe(false);
    expect(fieldErrors(r.error!)).toEqual({ confirmPassword: "The two passwords don't match." });
  });
  it("refuses a new password equal to the current one", () => {
    const r = changePasswordSchema.safeParse({ currentPassword: "abcd1234", newPassword: "abcd1234", confirmPassword: "abcd1234" });
    expect(r.success).toBe(false);
    expect(fieldErrors(r.error!).newPassword).toMatch(/different/);
  });
});

describe("colour code", () => {
  it("accepts a 6-digit hex colour, adds a missing # and upper-cases it", () => {
    expect(hexColor.parse("#3b82f6")).toBe("#3B82F6");
    expect(hexColor.parse(" 3B82F6 ")).toBe("#3B82F6");
    expect(isHexColor("#010123")).toBe(true);
  });
  it("refuses anything else", () => {
    for (const v of ["", "#fff", "#3B82F", "#3B82F6A", "#GGGGGG", "3B82-F6"]) expect(ok(hexColor, v), v).toBe(false);
    expect(isHexColor("blue")).toBe(false);
  });
});

describe("pincode, dates and times", () => {
  it("pincode: 6 digits, not starting with 0", () => {
    expect(ok(pincode, "302001")).toBe(true);
    for (const v of ["", "02001", "3020011", "30200a", "030200"]) expect(ok(pincode, v), v).toBe(false);
  });
  it("date: real YYYY-MM-DD dates only", () => {
    expect(ok(isoDate, "2026-10-30")).toBe(true);
    expect(ok(isoDate, "2028-02-29")).toBe(true);
    for (const v of ["2026-02-30", "2026-13-01", "26-10-30", "2026/10/30", "2026-1-5", ""]) expect(ok(isoDate, v), v).toBe(false);
  });
  it("time: HH:MM in 24 hours", () => {
    expect(ok(timeOfDay, "09:30")).toBe(true);
    expect(ok(timeOfDay, "23:59")).toBe(true);
    for (const v of ["24:00", "9:30", "09:60", "09:30:00", "ab:cd"]) expect(ok(timeOfDay, v), v).toBe(false);
  });
});
