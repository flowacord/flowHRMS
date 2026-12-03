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

/**
 * A phone lying still indoors (3 Nov 2026, a test check-in at 9:29 am):
 * one fix a minute, wandering up to 54 m and back with accuracy ±12–57 m.
 * Before this rule the first minutes showed as a 108 m walk; once five
 * minutes had passed they turned into a stop.
 */
const BED: Array<[string, number, number]> = [
  ["09:30", 0, 17],
  ["09:31", 54, 36],
  ["09:32", 0, 18],
  ["09:33", 4, 19],
  ["09:34", 18, 57],
  ["09:35", 7, 12],
  ["09:36", 2, 20],
  ["09:37", 0, 20],
  ["09:38", 7, 27],
  ["09:39", 2, 24],
  ["09:40", 5, 30],
  ["09:41", 2, 13],
  ["09:42", 6, 20],
];
const bed = (upTo: string) =>
  BED.filter(([hhmm]) => hhmm <= upTo).map(([hhmm, m, acc]) => point(hhmm, m, { accuracyM: acc }));
const liveDay = (points: RoutePointIn[], nowAt: string) =>
  analyseDay({ points, signals: [], checkInAt: at("09:29"), checkOutAt: null, now: at(nowAt) });

describe("keeping still while the GPS wobbles", () => {
  it("never shows a wobble as a walk, however early you look", () => {
    for (const upTo of ["09:31", "09:32", "09:33", "09:34", "09:36", "09:42"]) {
      const day = liveDay(bed(upTo), upTo);
      expect(day.segments.some((s) => s.kind === "move"), `at ${upTo}`).toBe(false);
      expect(day.totals.metres, `at ${upTo}`).toBe(0);
    }
  });

  it("calls it stopped from two minutes on, before the five-minute stop rule", () => {
    const early = liveDay(bed("09:32"), "09:32");
    expect(early.segments.map((s) => s.kind)).toEqual(["stop"]);
    const later = liveDay(bed("09:42"), "09:42");
    expect(later.segments.map((s) => s.kind)).toEqual(["stop"]);
    expect(later.totals.stoppedSeconds).toBe(12 * 60);
  });

  it("still has a position to show in the first minute", () => {
    const first = liveDay(bed("09:30"), "09:30");
    expect(first.last).not.toBeNull();
    expect(first.totals.metres).toBe(0);
  });

  it("still sees someone walk off after sitting still", () => {
    const points = [...bed("09:36"), ...minutes("09:37", "09:50", (i) => 100 + i * 80)]; // ~1.3 m/s
    const day = liveDay(points, "09:50");
    expect(day.segments.map((s) => s.kind)).toEqual(["stop", "move"]);
    const walk = day.segments[1];
    expect(walk.kind === "move" && walk.mode).toBe("walk");
    expect(day.totals.metres).toBeGreaterThan(1000);
  });

  it("doesn't add the wobble at a traffic signal to a drive's distance", () => {
    const points = [
      ...minutes("09:00", "09:10", (i) => i * 500, { accuracyM: 25 }), // 5 km
      ...minutes("09:11", "09:14", (i) => 5_000 + (i % 2 ? 40 : 0), { accuracyM: 25 }), // waiting
      ...minutes("09:15", "09:24", (i) => 5_500 + i * 500, { accuracyM: 25 }), // 5 km more
    ];
    const day = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("09:24"), now: at("10:00") });
    expect(day.segments.map((s) => s.kind)).toEqual(["move"]);
    expect(day.totals.metres).toBeGreaterThan(9_950);
    expect(day.totals.metres).toBeLessThan(10_050); // the old sum of every step said 10,080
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

// ------------------------------------------------------- a fix every 5 s

/** Repeatable noise: the same "random" GPS scatter on every run. */
function scatter(seed: number) {
  let x = seed;
  const next = () => ((x = (x * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
  // Roughly normal, from the sum of four uniforms.
  return (sd: number) => ((next() + next() + next() + next() - 2) / 0.577) * sd;
}
const east = (m: number) => m / (111_320 * Math.cos((OFFICE.lat * Math.PI) / 180));

/** A walk at 1.3 m/s, 400 m north then 300 m east, a fix every 5 s, scattered by ~5 m. */
function walkAroundTheCorner(sd = 5, accuracyM = 8): { points: RoutePointIn[]; truth: (k: number) => [number, number] } {
  const noise = scatter(7);
  const truth = (k: number): [number, number] => {
    const along = k * 5 * 1.3;
    return along <= 400 ? [along, 0] : [400, Math.min(300, along - 400)];
  };
  const points: RoutePointIn[] = [];
  for (let k = 0; k * 5 * 1.3 <= 700; k++) {
    const [n, e] = truth(k);
    points.push({
      at: new Date(at("10:00").getTime() + k * 5_000),
      lat: OFFICE.lat + (n + noise(sd)) / 111_320,
      lng: OFFICE.lng + east(e + noise(sd)),
      accuracyM,
      speedMps: 1.3,
      isMocked: false,
      batteryPct: 80,
    });
  }
  return { points, truth };
}

describe("a walk recorded every few seconds", () => {
  const day = (points: RoutePointIn[]) =>
    analyseDay({ points, signals: [], checkInAt: at("09:59"), checkOutAt: at("10:10"), now: at("10:10") });

  it("measures the walk to within a few per cent, turn included", () => {
    const { points } = walkAroundTheCorner();
    const d = day(points);
    expect(d.segments.map((s) => s.kind)).toEqual(["move"]);
    expect(d.segments[0].kind === "move" && d.segments[0].mode).toBe("walk");
    expect(d.totals.metres).toBeGreaterThan(665);
    expect(d.totals.metres).toBeLessThan(735);
  });

  it("draws the line along the street, not across the scatter", () => {
    const { points } = walkAroundTheCorner();
    const path = day(points).path;
    expect(path.length).toBeGreaterThan(40);
    // Every drawn point within 10 m of the two streets walked: on the street.
    const off = path.map(([lat, lng]) => {
      const n = (lat - OFFICE.lat) * 111_320;
      const e = (lng - OFFICE.lng) / east(1);
      const toNorthStreet = n <= 400 ? Math.abs(e) : Math.hypot(e, n - 400);
      const toEastStreet = e >= 0 && e <= 300 ? Math.abs(n - 400) : Infinity;
      return Math.min(toNorthStreet, toEastStreet);
    });
    expect(Math.max(...off)).toBeLessThan(10);
  });

  it("ignores a single fix that leaps out and back", () => {
    const { points } = walkAroundTheCorner();
    const spiked = points.map((p, k) => (k === 30 ? { ...p, lng: p.lng + east(70), accuracyM: 12 } : p));
    const clean = day(points).totals.metres;
    expect(Math.abs(day(spiked).totals.metres - clean)).toBeLessThan(10);
  });
});

describe("rough positions from mobile towers and Wi-Fi", () => {
  const hop = [
    [0, 0, 300],
    [-280, 200, 200],
    [-140, -60, 90],
    [-280, 200, 200],
    [0, 0, 300],
    [-140, -60, 100],
  ] as const;
  /** Fixes hopping between a few fixed spots, one a minute from `from`. */
  const rough = (from: string, count: number) =>
    Array.from({ length: count }, (_, k) => {
      const [n, e, acc] = hop[k % hop.length];
      return {
        at: new Date(at(from).getTime() + k * 60_000),
        lat: OFFICE.lat + n / 111_320,
        lng: OFFICE.lng + east(e),
        accuracyM: acc,
        speedMps: 0,
        isMocked: false,
        batteryPct: 80,
      } satisfies RoutePointIn;
    });

  it("never zigzags them into a walk: an hour without GPS shows as that", () => {
    const points = [...minutes("09:00", "09:30", () => 0), ...rough("09:31", 59), ...minutes("10:30", "11:00", () => 0)];
    const d = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("11:00"), now: at("12:00") });
    expect(d.segments.map((s) => s.kind)).toEqual(["stop", "gap", "stop"]);
    expect(d.segments[1]).toMatchObject({ kind: "gap", reason: "weak_gps" });
    expect(d.totals.metres).toBe(0);
    expect(d.path).toEqual([]);
    expect(d.flags.map((f) => f.kind)).toEqual(["gap"]);
    expect(d.flags[0].text).toContain("no GPS fix");
  });

  it("lets rough fixes that agree with where someone sat keep the stop going", () => {
    const near = (from: string, count: number) =>
      rough(from, count).map((p, k) => ({ ...p, ...north(k % 2 ? 40 : -30), accuracyM: 80 }));
    const points = [...minutes("09:00", "09:30", () => 0), ...near("09:31", 30), ...minutes("10:01", "10:30", () => 0)];
    const d = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("10:30"), now: at("12:00") });
    expect(d.segments.map((s) => s.kind)).toEqual(["stop"]);
    expect(d.totals.metres).toBe(0);
  });

  it("counts at least the straight line when someone went somewhere without GPS", () => {
    const points = [...minutes("09:00", "09:20", () => 0), ...rough("09:21", 20), ...minutes("09:41", "10:00", () => 2_000)];
    const d = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("10:00"), now: at("12:00") });
    expect(d.segments.map((s) => s.kind)).toEqual(["stop", "gap", "stop"]);
    expect(d.segments[1]).toMatchObject({ kind: "gap", reason: "weak_gps" });
    const gap = d.segments[1];
    expect(gap.kind === "gap" && Math.abs((gap.metres ?? 0) - 2_000)).toBeLessThan(5);
    expect(Math.abs(d.totals.metres - 2_000)).toBeLessThan(5);
  });
});

// ------------------------------------------------- activity and dead reckoning

describe("what the phone's sensors say", () => {
  it("calls a crawl through traffic a drive when the phone says vehicle", () => {
    const points = minutes("09:00", "09:30", (i) => i * 100, { activity: "vehicle" }); // ~6 km/h
    const d = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("09:30"), now: at("10:00") });
    expect(d.segments.map((s) => s.kind)).toEqual(["move"]);
    expect(d.segments[0].kind === "move" && d.segments[0].mode).toBe("travel");
  });

  it("calls a brisk walk a walk when the phone says walking, whatever the speed", () => {
    const points = minutes("09:00", "09:20", (i) => i * 130, { activity: "walking" }); // ~7.8 km/h
    const d = analyseDay({ points, signals: [], checkInAt: at("09:00"), checkOutAt: at("09:20"), now: at("10:00") });
    expect(d.segments[0].kind === "move" && d.segments[0].mode).toBe("walk");
  });
});

describe("dead reckoning through a short stretch without GPS", () => {
  /** The corner walk with the GPS lost from 300 m to 500 m along, and the steps the phone counted throughout. */
  function walkWithGap(stride = 0.65, offsetDeg = 40) {
    const { points, truth } = walkAroundTheCorner();
    const along = (p: RoutePointIn) => ((p.at.getTime() - at("10:00").getTime()) / 1000) * 1.3;
    const kept = points.filter((p) => along(p) < 300 || along(p) > 500);
    const noise = scatter(11);
    const steps = [];
    const end = points[points.length - 1].at.getTime();
    for (let t = at("10:00").getTime(); t < end; t += 2_000) {
      const a = ((t - at("10:00").getTime()) / 1000) * 1.3;
      const bearing = a <= 400 ? 0 : 90; // north, then east
      steps.push({
        at: new Date(t),
        steps: Math.round((2 * 1.3) / stride),
        // The phone sits in a pocket at its own angle to the way they walk.
        headingDeg: (bearing + offsetDeg + noise(4) + 360) % 360,
      });
    }
    return { points: kept, steps, truth };
  }
  const day = (points: RoutePointIn[], steps?: Array<{ at: Date; steps: number; headingDeg: number | null }>) =>
    analyseDay({ points, steps, signals: [], checkInAt: at("09:59"), checkOutAt: at("10:10"), now: at("10:10") });
  const offStreet = (path: Array<[number, number]>) =>
    Math.max(
      ...path.map(([lat, lng]) => {
        const n = (lat - OFFICE.lat) * 111_320;
        const e = (lng - OFFICE.lng) / east(1);
        const toNorth = n <= 400 ? Math.abs(e) : Math.hypot(e, n - 400);
        const toEast = e >= 0 && e <= 300 ? Math.abs(n - 400) : Infinity;
        return Math.min(toNorth, toEast);
      }),
    );

  it("follows the walk round the corner, where a straight line would cut it", () => {
    const { points, steps } = walkWithGap();
    const without = day(points);
    const withSteps = day(points, steps);
    const nearCorner = (path: Array<[number, number]>) =>
      Math.min(...path.map(([lat, lng]) => Math.hypot((lat - OFFICE.lat) * 111_320 - 400, (lng - OFFICE.lng) / east(1))));
    // Without steps: a straight line across the corner, ~60 m short.
    expect(without.totals.metres).toBeLessThan(660);
    expect(nearCorner(without.path)).toBeGreaterThan(60);
    // With them: round the corner, on the streets, and the right length.
    expect(nearCorner(withSteps.path)).toBeLessThan(15);
    expect(offStreet(withSteps.path)).toBeLessThan(15);
    expect(withSteps.totals.metres).toBeGreaterThan(665);
    expect(withSteps.totals.metres).toBeLessThan(735);
    expect(withSteps.segments.map((s) => s.kind)).toEqual(["move"]);
  });

  it("never dead-reckons a drive: too few steps for the distance", () => {
    const { points } = walkWithGap();
    const few = [{ at: new Date(at("10:00").getTime() + 260_000), steps: 12, headingDeg: 10 }];
    expect(day(points, few).totals.metres).toBe(day(points).totals.metres);
  });

  it("leaves a gap longer than ten minutes alone", () => {
    const points = [...minutes("09:00", "09:20", () => 0), ...minutes("09:32", "09:50", () => 600)];
    const steps = Array.from({ length: 300 }, (_, k) => ({
      at: new Date(at("09:21").getTime() + k * 2_000),
      steps: 3,
      headingDeg: 0,
    }));
    const d = analyseDay({ points, steps, signals: [], checkInAt: at("09:00"), checkOutAt: at("09:50"), now: at("10:00") });
    expect(d.segments.map((s) => s.kind)).toEqual(["stop", "gap", "stop"]);
    expect(d.path).toEqual([]);
  });
});

describe("sitting still while the phone sends nothing", () => {
  // Phones send little or nothing while nobody moves: ten to fifteen quiet
  // minutes at a desk are part of the stop, not a missing route.
  const still = { activity: "still" as const };
  const run = (points: RoutePointIn[], signals: Parameters<typeof analyseDay>[0]["signals"] = []) =>
    analyseDay({ points, signals, checkInAt: at("09:00"), checkOutAt: at("10:00"), now: at("12:00") });

  it("keeps the stop going through a quiet stretch at the same spot", () => {
    const d = run([...minutes("09:00", "09:20", () => 0, still), ...minutes("09:34", "10:00", () => 3, still)]);
    expect(d.segments.map((s) => s.kind)).toEqual(["stop"]);
    expect(d.flags).toEqual([]);
    expect(d.totals.gapSeconds).toBe(0);
    expect(d.totals.stoppedSeconds).toBe(60 * 60);
  });

  it("keeps a whole still morning in place through many quiet stretches", () => {
    // Fixes seconds apart, then twelve quiet minutes, six times over, at one
    // desk. Smoothing across that once threw the fixes thousands of km off.
    const gaps = [60, 1, 5, 57, 20, 1, 63];
    const wobble = [0, 8, -6, 12, -3, 5, -9];
    const accuracy = [5, 25, 4, 50, 14, 3, 28];
    const quietDay: RoutePointIn[] = [];
    let t = at("09:00").getTime();
    for (let block = 0, k = 0; block < 6; block++) {
      for (let i = 0; i < 12; i++, k++) {
        t += gaps[i % 7] * 1000;
        quietDay.push({ ...point("00:00", wobble[k % 7], { ...still, accuracyM: accuracy[(k + 1) % 7] }), at: new Date(t) });
      }
      t += (12 * 60 + block * 40) * 1000;
    }
    const d = analyseDay({ points: quietDay, signals: [], checkInAt: at("09:00"), checkOutAt: quietDay[quietDay.length - 1].at, now: at("14:00") });
    expect(d.segments.map((s) => s.kind)).toEqual(["stop"]);
    expect(d.totals.metres).toBe(0);
    expect(d.flags).toEqual([]);
  });

  it("still flags it when they were somewhere else afterwards", () => {
    const d = run([...minutes("09:00", "09:20", () => 0, still), ...minutes("09:34", "10:00", () => 2_000, still)]);
    expect(d.segments.map((s) => s.kind)).toContain("gap");
    expect(d.flags.map((f) => f.kind)).toEqual(["gap"]);
  });

  it("still flags it when the phone didn't say still on both sides", () => {
    const d = run([...minutes("09:00", "09:20", () => 0, still), ...minutes("09:34", "10:00", () => 0)]);
    expect(d.flags.map((f) => f.kind)).toEqual(["gap"]);
  });

  it("still flags a silence longer than half an hour", () => {
    const d = analyseDay({
      points: [...minutes("09:00", "09:20", () => 0, still), ...minutes("09:52", "10:30", () => 0, still)],
      signals: [],
      checkInAt: at("09:00"),
      checkOutAt: at("10:30"),
      now: at("12:00"),
    });
    expect(d.flags.map((f) => f.kind)).toEqual(["gap"]);
  });

  it("still flags it, with the reason, when the phone said why it went quiet", () => {
    const d = run([...minutes("09:00", "09:20", () => 0, still), ...minutes("09:34", "10:00", () => 0, still)], [
      { at: at("09:21"), kind: "LOCATION_OFF" },
    ]);
    expect(d.segments.find((s) => s.kind === "gap")).toMatchObject({ reason: "location_off" });
  });
});

describe("steps taken inside one place", () => {
  it("never turns walking about an office floor into a long walk", () => {
    // Two good fixes at the same desk seven minutes apart, and 840 steps in
    // between: up and down the floor. The steps can't say where they went.
    const points = [...minutes("09:00", "09:10", () => 0), ...minutes("09:17", "09:30", () => 0)];
    const steps = Array.from({ length: 210 }, (_, k) => ({
      at: new Date(at("09:10").getTime() + 1_000 + k * 2_000),
      steps: 4,
      headingDeg: k < 105 ? 0 : 135,
    }));
    const d = analyseDay({ points, steps, signals: [], checkInAt: at("09:00"), checkOutAt: at("09:30"), now: at("10:00") });
    expect(d.totals.metres).toBeLessThan(50);
    expect(d.segments.map((s) => s.kind)).toEqual(["stop"]);
  });
});

describe("route sharing switched off during the day", () => {
  it("says the person switched it off, not that they never agreed", () => {
    const d = analyseDay({
      points: minutes("09:00", "13:19", () => 0),
      signals: [
        { at: at("13:19"), kind: "STOPPED", detail: "no_consent" },
        { at: at("13:20"), kind: "CONSENT_MISSING" },
      ],
      checkInAt: at("09:00"),
      checkOutAt: at("18:00"),
      now: at("19:00"),
    });
    const gap = d.segments.find((s) => s.kind === "gap");
    expect(gap).toMatchObject({ reason: "switched_off" });
    expect(d.flags.at(-1)!.text).toBe("No route for 4 h 41 min — switched off route sharing on their phone");
  });

  it("still says not agreed when it was never on", () => {
    const d = analyseDay({
      points: [],
      signals: [{ at: at("09:01"), kind: "CONSENT_MISSING" }],
      checkInAt: at("09:00"),
      checkOutAt: at("18:00"),
      now: at("19:00"),
    });
    expect(d.flags[0].text).toBe("Route not shared — hasn't agreed to share their route");
  });
});
