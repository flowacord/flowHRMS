import { describe, expect, it } from "vitest";
import { maskMobile, parseSignInIdentifier, MOBILE_COUNTRIES } from "@flowhrms/validation";

describe("maskMobile", () => {
  it("masks all but the last two digits", () => expect(maskMobile("+919876543245")).toBe("+91 XXXXXXXX45"));
  it("says Not set for nothing", () => { expect(maskMobile(null)).toBe("Not set"); expect(maskMobile("")).toBe("Not set"); });
  it("never echoes malformed input", () => expect(maskMobile("12345")).toBe("Not set"));
});
describe("parseSignInIdentifier", () => {
  it("normalises messy input", () => {
    for (const s of ["9876543210", "98765 43210", "+91-98765-43210", "09876543210", "919876543210", " +91 9876543210 "])
      expect(parseSignInIdentifier(s)).toEqual({ kind: "mobile", phone: "+919876543210" });
  });
  it("treats emails as emails, lower-cased", () => expect(parseSignInIdentifier(" A@B.in ")).toEqual({ kind: "email", email: "a@b.in" }));
  it("rejects non-mobiles", () => { expect(parseSignInIdentifier("1234567890").kind).toBe("invalid"); expect(parseSignInIdentifier("").kind).toBe("invalid"); });
});
it("only India is enabled", () => expect(MOBILE_COUNTRIES.filter((c) => c.enabled).map((c) => c.iso)).toEqual(["IN"]));
