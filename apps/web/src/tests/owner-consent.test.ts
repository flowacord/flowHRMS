import { describe, expect, it } from "vitest";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import { ownerConsentChoicesFromBody } from "@/lib/consent/owner";

/**
 * The consent an owner gives when a company is created from the mobile app
 * (lib/consent/owner.ts): exactly what was ticked, and the old single
 * "I agree" box counts as the required purposes only — never optional ones.
 */
const required = (key: "account_holder" | "customer_terms") =>
  CURRENT_DOCUMENTS[key].purposes.filter((p) => p.required).map((p) => p.key);
const optional = (key: "account_holder" | "customer_terms") =>
  CURRENT_DOCUMENTS[key].purposes.filter((p) => !p.required).map((p) => p.key);

describe("ownerConsentChoicesFromBody", () => {
  it("refuses when nothing was agreed", () => {
    expect(ownerConsentChoicesFromBody({}).ok).toBe(false);
    expect(ownerConsentChoicesFromBody({ dpdpConsent: false }).ok).toBe(false);
    expect(ownerConsentChoicesFromBody({ dpdpConsent: "true" }).ok).toBe(false);
  });

  it("treats the single box as the required purposes only", () => {
    const result = ownerConsentChoicesFromBody({ dpdpConsent: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const choice of [...result.account, ...result.company]) {
      expect(choice.granted).toBe(choice.required);
    }
  });

  it("records exactly the purposes ticked, optional ones included", () => {
    const result = ownerConsentChoicesFromBody({
      consents: {
        account_holder: [...required("account_holder"), ...optional("account_holder")],
        customer_terms: required("customer_terms"),
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.account.every((c) => c.granted)).toBe(true);
    expect(result.company.filter((c) => c.granted).map((c) => c.key).sort()).toEqual(
      required("customer_terms").sort(),
    );
  });

  it("refuses ticks that miss a required purpose, even with the single box set", () => {
    const missing = ownerConsentChoicesFromBody({
      dpdpConsent: true,
      consents: { account_holder: [], customer_terms: required("customer_terms") },
    });
    expect(missing.ok).toBe(false);
  });
});
