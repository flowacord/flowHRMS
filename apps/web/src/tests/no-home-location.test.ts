/**
 * A person with no work location, in a company that has locations.
 *
 * This is a setup gap, not "no location needed": the check-in is still
 * recorded but goes to the manager for approval, saying why. It used to
 * pass silently on the web, and on the phone it was judged against
 * whichever location the database returned first (shown as their own).
 */
import { describe, expect, it } from "vitest";
import {
  assessArea,
  computeCheckInState,
  NO_WORK_LOCATION,
  workLocationLabel,
  type AttendanceContext,
} from "@/lib/attendance/policy";

const office = { id: "b1", name: "Amit Book Depot", lat: 19.3, lng: 73.06, radiusM: 100 };
const here = { lat: 19.3, lng: 73.06, accuracyM: 10 };

describe("assessArea with no work location", () => {
  it("is unconfirmed, naming the reason, when the company has locations", () => {
    expect(assessArea({ locationRequired: true, branches: [], coords: here, areaMissing: true })).toEqual({
      outcome: "UNCONFIRMED",
      distanceM: null,
      label: NO_WORK_LOCATION,
      branch: null,
    });
  });

  it("is unconfirmed even with location off", () => {
    expect(assessArea({ locationRequired: true, branches: [], coords: null, areaMissing: true }).outcome).toBe(
      "UNCONFIRMED",
    );
  });

  it("changes nothing when location isn't required", () => {
    expect(assessArea({ locationRequired: false, branches: [], coords: here, areaMissing: true }).outcome).toBe(
      "NOT_REQUIRED",
    );
  });

  it("changes nothing for a company with no locations", () => {
    expect(assessArea({ locationRequired: true, branches: [], coords: here }).outcome).toBe("NOT_REQUIRED");
  });

  it("still matches staff who work across locations", () => {
    const area = assessArea({ locationRequired: true, branches: [office], coords: here, areaMissing: true });
    expect(area.outcome).toBe("INSIDE");
    expect(area.branch?.name).toBe("Amit Book Depot");
  });
});

describe("computeCheckInState with no work location", () => {
  const context: AttendanceContext = {
    timezone: "Asia/Kolkata",
    homeBranch: null,
    branches: [],
    canCheckInAtAnyBranch: false,
    branchMissing: true,
    shift: { name: "General", startMinutes: 570, endMinutes: 1110, graceMinutes: 10 },
    locationRequired: true,
    multiplePunchAllowed: false,
    today: null,
  };

  it("asks for a reason and says the work location isn't set", () => {
    const state = computeCheckInState(context, here, new Date("2026-12-03T03:30:00Z"));
    expect(state.location.outcome).toBe("UNCONFIRMED");
    expect(state.consequence).toEqual({
      sentence: "Your work location isn't set.",
      detail: "You can still check in. It will be sent to your manager for approval with your reason.",
      requiresReason: true,
    });
  });
});

describe("workLocationLabel (the location shown on the phone)", () => {
  it("shows their own location", () => {
    expect(workLocationLabel({ homeName: "Amit Book Depot", roaming: true, companyHasLocations: true })).toBe(
      "Amit Book Depot",
    );
  });

  it("never shows another location as theirs", () => {
    expect(workLocationLabel({ homeName: null, roaming: false, companyHasLocations: true })).toBe(
      "Work location not set",
    );
  });

  it("says any location for staff who work across locations", () => {
    expect(workLocationLabel({ homeName: null, roaming: true, companyHasLocations: true })).toBe(
      "Any of your locations",
    );
  });

  it("keeps the old wording for a company with no locations", () => {
    expect(workLocationLabel({ homeName: null, roaming: false, companyHasLocations: false })).toBe("Main Branch");
  });

  it("drops the placeholder marker from location names", () => {
    expect(workLocationLabel({ homeName: "Head Office (placeholder)", roaming: false, companyHasLocations: true })).toBe(
      "Head Office",
    );
  });
});
