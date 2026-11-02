import { describe, expect, it } from "vitest";
import {
  analyseDay,
  fromStoredSummary,
  liveStatus,
  metresBetween,
  toStoredSummary,
  type RoutePointIn,
} from "@/lib/route/analyse";

/**
 * ROUTE-TRACKING.md §4. A day is built from one-minute fixes; positions are
 * offsets in metres from an office in Bengaluru so distances read plainly.
 */

const at = (hhmm: string) => new Date(`2026-11-02T${hhmm}:00+05:30`);
const OFFICE = { lat: 12.9716, lng: 77.5946 };
const north = (m: number) => ({ lat: OFFICE.lat + m / 111_320, lng: OFFICE.lng });

function point(hhmm: string, metresNorth: number, extra: Partial<RoutePointIn> = {}): RoutePointIn {
  return { at: at(hhmm), ...north(metresNorth), accuracyM: 10, speedMps: null, isMocked: false, batteryPct: 80, ...extra };
}

/** One fix a minute from `from` to `to` (inclusive), at `metresNorth(minute)`. */
function minutes(from: string, to: string, metresNorth: (i: number) => number, extra: Partial<RoutePointIn> = {}) {
  const out: RoutePointIn[] = [];
  for (let t = at(from).getTime(), i = 0; t <= at(to).getTime(); t += 60_000, i++) {
    const d = new Date(t);
    out.push({ ...point("00:00", metresNorth(i), extra), at: d });
  }
  return out;
}

describe("analyseDay", () => {
  it("turns a morning at the office, a drive and a client stop into stop · travel · stop", () => {
    const points = [
      ...minutes("09:00", "09:20", () => 0), // office
      ...minutes("09:21", "09:40", (i) => (i + 1) * 500), // 10 km north in 20 min
      ...minutes("09:41", "10:30", () => 10_000), // client
    ];
    const day = analyseDay({
      points,
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: at("10:30"),
      now: at("12:00"),
      known: [{ name: "Head office", ...OFFICE, radiusM: 200 }],
    });
    expect(day.segments.map((s) => s.kind)).toEqual(["stop", "move", "stop"]);
    const [office, drive, client] = day.segments;
    expect(office.kind === "stop" && office.place).toBe("Head office");
    expect(client.kind === "stop" && client.place).toBeNull();
    expect(drive.kind === "move" && drive.mode).toBe("travel");
    expect(day.totals.metres).toBeGreaterThan(9_500);
    expect(day.totals.metres).toBeLessThan(10_500);
    expect(day.flags).toEqual([]);
    expect(day.path.length).toBeGreaterThan(2);
  });

  it("calls slow movement a walk", () => {
    const points = minutes("09:00", "09:30", (i) => i * 60); // 1 m/s
    const day = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("09:30"), now: at("10:00") });
    expect(day.segments).toHaveLength(1);
    expect(day.segments[0].kind === "move" && day.segments[0].mode).toBe("walk");
  });

  it("shows silence as a gap, with the reason the phone gave", () => {
    const points = [...minutes("09:00", "09:30", () => 0), ...minutes("10:30", "11:00", () => 0)];
    const day = analyseDay({
      points,
      signals: [{ at: at("09:31"), kind: "LOCATION_OFF" }],
      checkInAt: at("09:00"),
      checkOutAt: at("11:00"),
      now: at("12:00"),
    });
    const gap = day.segments.find((s) => s.kind === "gap");
    expect(gap).toMatchObject({ kind: "gap", reason: "location_off", ongoing: false });
    expect(gap!.seconds).toBe(60 * 60);
    expect(day.flags.map((f) => f.kind)).toEqual(["gap"]);
    expect(day.flags[0].text).toContain("No route for 1 h");
    expect(day.flags[0].text).toContain("location was switched off");
  });

  it("counts the time before the first point and after the last one", () => {
    const day = analyseDay({
      points: minutes("09:30", "10:00", () => 0),
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: null,
      now: at("10:45"),
    });
    const gaps = day.segments.filter((s) => s.kind === "gap");
    expect(gaps).toHaveLength(2);
    expect(gaps[1]).toMatchObject({ ongoing: true, reason: "no_signal" });
    expect(day.flags.at(-1)!.text).toMatch(/^No route since then/);
    expect(day.flags.at(-1)!.until).toBeNull();
  });

  it("flags a day with nothing from the phone as not shared", () => {
    const day = analyseDay({
      points: [],
      signals: [{ at: at("09:01"), kind: "BACKGROUND_DENIED" }],
      checkInAt: at("09:00"),
      checkOutAt: null,
      now: at("11:00"),
    });
    expect(day.flags).toHaveLength(1);
    expect(day.flags[0]).toMatchObject({ kind: "not_shared", until: null });
    expect(day.flags[0].text).toContain("permission was taken away");
    expect(day.last).toBeNull();
  });

  it("ignores and flags fake-GPS positions, without calling them a gap", () => {
    const points = [
      ...minutes("09:00", "09:20", () => 0),
      ...minutes("09:21", "09:50", () => 25_000, { isMocked: true }),
      ...minutes("09:51", "10:10", () => 0),
    ];
    const day = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("10:10"), now: at("11:00") });
    expect(day.flags.map((f) => f.kind)).toEqual(["mock"]);
    expect(day.flags[0].until).toEqual(at("09:50"));
    expect(day.segments.some((s) => s.kind === "gap")).toBe(false);
    expect(day.totals.metres).toBeLessThan(100);
  });

  it("drops and flags an impossible jump", () => {
    const points = [
      ...minutes("09:00", "09:10", () => 0),
      point("09:11", 50_000),
      ...minutes("09:12", "09:20", () => 0),
    ];
    const day = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("09:20"), now: at("10:00") });
    expect(day.flags.map((f) => f.kind)).toEqual(["jump"]);
    expect(day.totals.metres).toBeLessThan(100);
  });

  it("never calls a check-out between punches a gap", () => {
    const day = analyseDay({
      points: [...minutes("09:00", "13:00", () => 0), ...minutes("14:00", "18:00", () => 0)],
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: at("18:00"),
      now: at("19:00"),
      breaks: [{ from: at("13:00"), to: at("14:00") }],
    });
    expect(day.segments.some((s) => s.kind === "gap")).toBe(false);
    expect(day.flags).toEqual([]);
  });

  it("ignores points outside the working day", () => {
    const day = analyseDay({
      points: [point("08:00", 5000), ...minutes("09:00", "09:30", () => 0), point("19:00", 9000)],
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: at("09:30"),
      now: at("20:00"),
    });
    expect(day.segments.map((s) => s.kind)).toEqual(["stop"]);
    expect(day.last!.at).toEqual(at("09:30"));
  });

  it("checks a Reached tap against where the phone was", () => {
    const points = minutes("09:00", "10:00", () => 0);
    const day = analyseDay({
      points,
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: at("10:00"),
      now: at("11:00"),
      visits: [
        { at: at("09:30"), ...north(2000), placeName: "Sharma Traders" },
        { at: at("09:45"), ...north(100), placeName: "Gupta Stores" },
      ],
    });
    expect(day.flags).toHaveLength(1);
    expect(day.flags[0]).toMatchObject({ kind: "visit_far" });
    expect(day.flags[0].text).toBe("Reached Sharma Traders was tapped 2.0 km from where the phone was");
  });

  it("flags a Reached tap made while the route was off", () => {
    const points = [...minutes("09:00", "09:10", () => 0), ...minutes("10:00", "10:10", () => 0)];
    const day = analyseDay({
      points,
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: at("10:10"),
      now: at("11:00"),
      visits: [{ at: at("09:40"), ...north(3000), placeName: "Sharma Traders" }],
    });
    expect(day.flags.map((f) => f.kind)).toEqual(["gap", "visit_in_gap"]);
  });

  it("keeps segments and flags through the stored summary", () => {
    const day = analyseDay({
      points: [...minutes("09:00", "09:30", () => 0), ...minutes("10:30", "11:00", (i) => i * 400)],
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: at("11:00"),
      now: at("12:00"),
    });
    const back = fromStoredSummary(JSON.parse(JSON.stringify(toStoredSummary(day))))!;
    expect(back.segments.map((s) => s.kind)).toEqual(day.segments.map((s) => s.kind));
    expect(back.flags).toEqual(day.flags);
    expect(fromStoredSummary({ v: 2 })).toBeNull();
  });
});

describe("liveStatus", () => {
  const now = at("12:00");
  it("reads the team map's states", () => {
    expect(liveStatus({ checkedIn: false, checkedOut: false, lastAt: null, lastSegment: null, now })).toBe("not_checked_in");
    expect(liveStatus({ checkedIn: true, checkedOut: true, lastAt: at("11:59"), lastSegment: "stop", now })).toBe("checked_out");
    expect(liveStatus({ checkedIn: true, checkedOut: false, lastAt: null, lastSegment: null, now })).toBe("not_sharing");
    expect(liveStatus({ checkedIn: true, checkedOut: false, lastAt: at("11:30"), lastSegment: "move", now })).toBe("offline");
    expect(liveStatus({ checkedIn: true, checkedOut: false, lastAt: at("11:58"), lastSegment: "stop", now })).toBe("stopped");
    expect(liveStatus({ checkedIn: true, checkedOut: false, lastAt: at("11:58"), lastSegment: "move", now })).toBe("moving");
  });
});

describe("metresBetween", () => {
  it("measures a kilometre north as a kilometre", () => {
    expect(Math.abs(metresBetween(OFFICE, north(1000)) - 1000)).toBeLessThan(2);
  });
});
