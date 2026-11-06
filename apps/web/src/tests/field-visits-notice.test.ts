import { describe, expect, it } from "vitest";
import { CURRENT_DOCUMENTS, canonicalBody } from "@/lib/consent/documents";

// FIELD-VISITS-MODULE.md §9: every published text that describes location
// must say it is also taken at field-visit taps — and never in between.
describe("notices that mention field visits", () => {
  it("say location is taken at visit taps, as a choice of its own", () => {
    const e = canonicalBody(CURRENT_DOCUMENTS.employee);
    expect(e).toContain("when you tap Going out, Reached");
    expect(e).toContain("Field visits, if your company uses them");
    expect(e).toContain("recorded without location, so their travel distance");
    expect(CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key)).toEqual([
      "work_records",
      "checkin_location",
      "visit_location",
      "work_route",
    ]);
    expect(canonicalBody(CURRENT_DOCUMENTS.customer_terms)).toContain("at each field-visit tap");
    expect(canonicalBody(CURRENT_DOCUMENTS.terms)).toContain("at field-visit taps where a company uses");
    const p = canonicalBody(CURRENT_DOCUMENTS.privacy);
    expect(p).toContain("field-visit taps where their company uses field visits), the route during working hours");
    expect(p).toContain("every few seconds from check-in to check-out");
  });

  it("keep the visit location consent optional", () => {
    const visit = CURRENT_DOCUMENTS.employee.purposes.find((p) => p.key === "visit_location");
    expect(visit?.required).toBe(false);
    expect(CURRENT_DOCUMENTS.employee.version).toBe(5);
  });
});

// ROUTE-TRACKING.md §2: the route is a choice of its own, limited to the
// working day, and refusing it never stops anyone checking in.
describe("notices that mention route tracking", () => {
  it("say when the route is recorded, how long it is kept, and what refusing means", () => {
    const e = canonicalBody(CURRENT_DOCUMENTS.employee);
    expect(e).toContain("from check-in to check-out");
    expect(e).toContain("Never before check-in or after check-out");
    expect(e).toContain("deleted after 60 days");
    expect(e).toContain("never stops you checking in");
    // v5: steps and activity, only if the person allows them on the phone.
    expect(e).toContain("if you also allow “Physical activity” on your phone, the steps it counts");
    expect(canonicalBody(CURRENT_DOCUMENTS.privacy)).toContain("Refusing it changes nothing else.");
    const route = CURRENT_DOCUMENTS.employee.purposes.find((p) => p.key === "work_route");
    expect(route?.required).toBe(false);
    // v6 (6 Nov 2026) adds push, providers and retention; the route text carries forward.
    expect(CURRENT_DOCUMENTS.privacy.version).toBe(6);
  });
});
