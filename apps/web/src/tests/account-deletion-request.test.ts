import { describe, expect, it } from "vitest";
import {
  ACCOUNT_DELETION_PREFIX,
  SELF_SERVICE_REQUEST_TYPES,
  isAccountDeletionRequest,
  requestLabel,
} from "@/lib/consent/requests";

describe("account deletion requests", () => {
  const fromApp = { type: "ERASURE" as const, details: `${ACCOUNT_DELETION_PREFIX} from the FlowHRMS Android app.` };
  const fromWeb = { type: "ERASURE" as const, details: `${ACCOUNT_DELETION_PREFIX} on the FlowHRMS website.` };
  const partial = { type: "ERASURE" as const, details: "Please remove my old address proof." };

  it("are erasures that start with the agreed line", () => {
    expect(isAccountDeletionRequest(fromApp)).toBe(true);
    expect(isAccountDeletionRequest(fromWeb)).toBe(true);
    expect(isAccountDeletionRequest(partial)).toBe(false);
    // Only an erasure can be one, whatever its text says.
    expect(isAccountDeletionRequest({ type: "GRIEVANCE", details: fromApp.details })).toBe(false);
  });

  it("are named as such wherever requests are listed", () => {
    expect(requestLabel(fromApp)).toBe("Account deletion");
    expect(requestLabel(partial)).toBe("Erasure");
    expect(requestLabel({ type: "WITHDRAWAL", details: "Consent withdrawn" })).toBe("Consent withdrawn");
  });

  it("can be chosen on the website's request form", () => {
    expect(SELF_SERVICE_REQUEST_TYPES.map((t) => t.value)).toContain("ACCOUNT_DELETION");
  });
});
