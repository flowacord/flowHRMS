import { describe, expect, it } from "vitest";
import { mobileInputSeed, mobileInputValue } from "@/components/forms/mobile-input-value";
import { maskAuditPhones, maskPhonesInText, mobileChangeSummary } from "@/lib/audit/mask-phones";

describe("mobileInputValue", () => {
  it("joins the dial code and ten digits into E.164", () => {
    expect(mobileInputValue("+91", "98765 43210")).toBe("+919876543210");
    expect(mobileInputValue("+91", "9876543210")).toBe("+919876543210");
  });

  it("is null for a country that is not enabled", () => {
    expect(mobileInputValue("+971", "9876543210")).toBeNull();
    expect(mobileInputValue("+999", "9876543210")).toBeNull();
  });

  it("is null for too few digits, a bad first digit or letters", () => {
    expect(mobileInputValue("+91", "12345")).toBeNull();
    expect(mobileInputValue("+91", "1234567890")).toBeNull();
    expect(mobileInputValue("+91", "98765abcde")).toBeNull();
    expect(mobileInputValue("+91", "919876543210")).toBeNull();
    expect(mobileInputValue("+91", "")).toBeNull();
  });
});

describe("maskAuditPhones", () => {
  it("leaves an already-masked value as it is", () => {
    expect(maskAuditPhones({ oldPhone: "+91 XXXXXXXX00", newPhone: "+91 XXXXXXXX45" })).toEqual({
      oldPhone: "+91 XXXXXXXX00",
      newPhone: "+91 XXXXXXXX45",
    });
  });

  it("masks the phone in a changed row's before and after", () => {
    expect(maskAuditPhones({ phone: "+919876543210" })).toEqual({ phone: "+91 XXXXXXXX10" });
  });

  it("masks phone-like keys, nested, and leaves the rest", () => {
    expect(maskAuditPhones({ name: "A", phone: "+919876543299", nested: { oldPhone: "+919876543211" } })).toEqual({
      name: "A",
      phone: "+91 XXXXXXXX99",
      nested: { oldPhone: "+91 XXXXXXXX11" },
    });
  });

  it("never echoes an unreadable phone value", () => {
    expect(maskAuditPhones({ phone: "9876543210" })).toEqual({ phone: "Not set" });
  });

  it("masks a full number inside any string value and passes non-objects through", () => {
    expect(maskAuditPhones({ note: "was +919876543210 before" })).toEqual({ note: "was +91 XXXXXXXX10 before" });
    expect(maskAuditPhones(null)).toBeNull();
    expect(maskAuditPhones(5)).toBe(5);
  });
});

describe("mobileChangeSummary", () => {
  it("shows masked old and new for a changed row, nothing for others", () => {
    expect(
      mobileChangeSummary("user.mobile_changed", { phone: "+919876543210" }, { phone: "+919876543245" }),
    ).toBe("+91 XXXXXXXX10 \u2192 +91 XXXXXXXX45");
    expect(mobileChangeSummary("user.updated", { phone: "+919876543210" }, null)).toBeNull();
  });
});

describe("maskPhonesInText", () => {
  it.each(["+91 98765 43210", "9876543210", "098765-43210", "91 9876543210", "+919876543210", "98765.43210"])(
    "masks %s",
    (typed) => {
      expect(maskPhonesInText(`call ${typed} now`)).toBe("call +91 XXXXXXXX10 now");
    },
  );

  it("leaves other numbers and text alone", () => {
    expect(maskPhonesInText("Room 12, 3 weeks, code 123456")).toBe("Room 12, 3 weeks, code 123456");
    expect(maskPhonesInText("order 12345678901234")).toBe("order 12345678901234");
  });
});

describe("mobile input seed", () => {
  it("shows an empty box when there is no number", () => {
    expect(mobileInputSeed("")).toEqual({ dial: "+91", digits: "" });
    expect(mobileInputSeed(undefined)).toEqual({ dial: "+91", digits: "" });
  });
  it("splits a held +91 number into the code and ten digits", () => {
    expect(mobileInputSeed("+919876543210")).toEqual({ dial: "+91", digits: "9876543210" });
  });
  it("round-trips with the value it reports", () => {
    const seed = mobileInputSeed("+919876543210");
    expect(mobileInputValue(seed.dial, seed.digits)).toBe("+919876543210");
  });
  it("ignores a number it does not recognise", () => {
    expect(mobileInputSeed("9876543210")).toEqual({ dial: "+91", digits: "" });
  });
});
