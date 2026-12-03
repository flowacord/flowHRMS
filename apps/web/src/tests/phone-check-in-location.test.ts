/**
 * The phone's check-in location judgement (judgeCheckInLocation) is the
 * web's own (assessArea), so the two can't disagree:
 *
 * - inside/outside is decided by distance; only GPS worse than 200 m is
 *   "can't confirm" (edge-cases.md). The phone used to add its own
 *   "boundary uncertainty" band (distance ± accuracy) and send those for
 *   approval;
 * - staff who work across locations are matched to a location whose own
 *   radius contains them before a nearer one that doesn't. The phone used
 *   to pick the nearest by distance and could then call them outside;
 * - each radius is the location's own, else the company default.
 */
import { describe, expect, it } from "vitest";
import { judgeCheckInLocation, NO_WORK_LOCATION } from "@/lib/attendance/policy";

const M_PER_DEG = (6_371_000 * Math.PI) / 180;
const BASE = { lat: 19.3, lng: 73.06 };
/** A position `metres` due north of BASE. */
const north = (metres: number, accuracyM: number | null = 10) => ({
  lat: BASE.lat + metres / M_PER_DEG,
  lng: BASE.lng,
  accuracyM,
});
const loc = (id: string, northM: number, radiusM: number | null) => ({
  id,
  name: id,
  lat: BASE.lat + northM / M_PER_DEG,
  lng: BASE.lng,
  radiusM,
});

const shop = loc("Shop", 0, 100);
const base = { home: shop, others: [], roams: false, companyRadiusM: 300, areaMissing: false };

describe("judgeCheckInLocation", () => {
  it("is inside when the distance is within the radius, whatever the accuracy", () => {
    const r = judgeCheckInLocation({ ...base, coords: north(90, 20) });
    expect(r.outcome).toBe("INSIDE");
    expect(r.branchId).toBe("Shop");
  });

  it("is outside past the radius", () => {
    const r = judgeCheckInLocation({ ...base, coords: north(110, 20) });
    expect(r.outcome).toBe("OUTSIDE");
    expect(Math.round(r.distanceM!)).toBe(110);
  });

  it("can't confirm GPS worse than 200 m", () => {
    const r = judgeCheckInLocation({ ...base, coords: north(10, 250) });
    expect(r).toMatchObject({ outcome: "UNCONFIRMED", label: "Location could not be confirmed", branchId: "Shop" });
  });

  it("can't confirm with location off, recorded against their home location", () => {
    const r = judgeCheckInLocation({ ...base, coords: null });
    expect(r).toMatchObject({ outcome: "UNCONFIRMED", label: "Location is off", branchId: "Shop" });
  });

  it("uses the company default for a location without its own radius", () => {
    const r = judgeCheckInLocation({ ...base, home: loc("Shop", 0, null), companyRadiusM: 500, coords: north(400) });
    expect(r).toMatchObject({ outcome: "INSIDE", radiusM: 500 });
  });

  it("matches roaming staff to the location whose radius contains them, not the nearest", () => {
    const warehouse = loc("Warehouse", 250, 300); // 250 m away, 300 m radius: inside
    const kiosk = loc("Kiosk", 100, 50); // 100 m away, 50 m radius: outside
    const r = judgeCheckInLocation({ ...base, home: null, others: [kiosk, warehouse], roams: true, coords: north(0) });
    expect(r).toMatchObject({ outcome: "INSIDE", branchId: "Warehouse" });
  });

  it("judges others only against their own location", () => {
    const warehouse = loc("Warehouse", 0, 300);
    const r = judgeCheckInLocation({ ...base, home: loc("Shop", 1000, 100), others: [warehouse], coords: north(0) });
    expect(r).toMatchObject({ outcome: "OUTSIDE", branchId: "Shop" });
  });

  it("sends a missing work location for approval, saying why", () => {
    const r = judgeCheckInLocation({ ...base, home: null, areaMissing: true, coords: north(0) });
    expect(r).toMatchObject({ outcome: "UNCONFIRMED", label: NO_WORK_LOCATION, branchId: null });
  });

  it("keeps the phone's behaviour for a company with no locations", () => {
    expect(judgeCheckInLocation({ ...base, home: null, coords: north(0) }).outcome).toBe("INSIDE");
    expect(judgeCheckInLocation({ ...base, home: null, coords: null })).toMatchObject({
      outcome: "UNCONFIRMED",
      label: "Location is off",
    });
  });
});
