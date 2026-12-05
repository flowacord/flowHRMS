/**
 * The after-hours watch (spec 2026-12-05-overtime-design §6.8, §6.11), with
 * the database stubbed in memory.
 *
 * - After an automatic check-out, while overtime is on and before the
 *   day's cut-off, the phone keeps recording (routeStanding gives `watch`)
 *   until the two latest after-hours points are both outside the area.
 * - Points in that window land on the day; later ones are dropped.
 * - One reminder per day, once the reminder delay has passed and the
 *   person is still inside.
 * - The day's route analysis leaves the after-hours points out, and the
 *   summary carries the minutes outside the area during the REGULAR
 *   punches, field trips excluded.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readWorkPolicy, type PresenceArea, type WorkPolicy } from "@/lib/overtime/policy";

type Punch = { recordId: string; sequence: number; kind: "REGULAR" | "OVERTIME"; checkInAt: Date; checkOutAt: Date | null };
type Point = {
  tenantId: string;
  membershipId: string;
  recordId: string;
  at: Date;
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  isMocked: boolean;
  batteryPct: number | null;
  activity: string | null;
};
type Rec = {
  id: string;
  tenantId: string;
  membershipId: string;
  workDate: Date;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  policySnapshot: unknown;
  updatedAt: Date;
  punches: Punch[];
  overtimeRequest: { id: string; fromAt: Date; punchInAt: Date } | null;
};

const h = vi.hoisted(() => ({
  policy: {} as WorkPolicy,
  areas: [] as PresenceArea[],
  record: null as Rec | null,
  points: [] as Point[],
  trips: [] as Array<{ startedAt: Date; endedAt: Date | null }>,
  upserts: [] as Array<Record<string, unknown>>,
  steps: [] as Array<{ recordId: string; at: Date }>,
  signals: [] as Array<{ recordId: string | null; at: Date }>,
  reminder: vi.fn(),
  companyOn: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn(), recordSystemAuditEvent: vi.fn() }));
vi.mock("@/lib/attendance/auto-checkout", () => ({ settleAutoCheckOuts: vi.fn(async () => []) }));
vi.mock("@/lib/attendance/service", () => ({
  loadAttendancePolicyMeta: vi.fn(async () => ({ radiusM: 100, version: 1 })),
}));
vi.mock("@/lib/overtime/service", () => ({
  loadWorkPolicy: vi.fn(async () => h.policy),
  presenceAreasFor: vi.fn(async () => h.areas),
}));
vi.mock("@/lib/notifications", () => ({ notify: { overtimeReminder: h.reminder } }));
vi.mock("@/lib/route/switch", () => ({
  routeTrackingOn: vi.fn(async () => h.companyOn),
  trackedRole: (roleKey: string) => roleKey !== "OWNER",
}));
vi.mock("@/lib/field-visits/team", () => ({ loadTeam: vi.fn(async () => []), loadTeamScope: vi.fn(async () => null) }));
vi.mock("@/lib/auth/api-auth", () => ({
  resolveApiAuth: vi.fn(async () => ({ ok: true, session: session() })),
  apiAuthError: vi.fn(),
}));
vi.mock("@/lib/consent/record", () => ({
  consentStandings: vi.fn(async () => [
    { key: "employee", status: { state: "current", choices: [{ key: "work_route", granted: true }] } },
  ]),
}));

type Where = { tenantId?: string; recordId?: string; at?: { gte?: Date; lt?: Date } };
vi.mock("@/lib/db", () => {
  const punches = () => h.record?.punches ?? [];
  const db = {
    attendancePunch: {
      findFirst: vi.fn(async () => {
        const open = punches().find((p) => p.checkOutAt === null);
        return open ? { recordId: open.recordId, checkInAt: open.checkInAt } : null;
      }),
      findMany: vi.fn(async () => punches()),
    },
    attendanceRecord: {
      findFirst: vi.fn(async () =>
        h.record ? { ...h.record, punches: [...h.record.punches].sort((a, b) => a.sequence - b.sequence) } : null,
      ),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; updatedAt?: Date }; data: Record<string, unknown> }) => {
        const r = h.record;
        if (!r || r.id !== where.id) return { count: 0 };
        if (where.updatedAt && where.updatedAt.getTime() !== r.updatedAt.getTime()) return { count: 0 };
        Object.assign(r, data, { updatedAt: new Date(r.updatedAt.getTime() + 1) });
        return { count: 1 };
      }),
    },
    routePoint: {
      findMany: vi.fn(
        async ({ where, orderBy, take }: { where: Where; orderBy?: { at: "asc" | "desc" }; take?: number }) => {
          let rows = h.points.filter(
            (p) =>
              (!where.recordId || p.recordId === where.recordId) &&
              (!where.at?.gte || p.at.getTime() >= where.at.gte.getTime()) &&
              (!where.at?.lt || p.at.getTime() < where.at.lt.getTime()),
          );
          rows = rows.sort((a, b) => a.at.getTime() - b.at.getTime());
          if (orderBy?.at === "desc") rows.reverse();
          return take ? rows.slice(0, take) : rows;
        },
      ),
      createMany: vi.fn(async ({ data }: { data: Point[] }) => {
        for (const row of data) {
          if (!h.points.some((p) => p.at.getTime() === row.at.getTime())) h.points.push(row);
        }
        return { count: data.length };
      }),
      deleteMany: vi.fn(),
    },
    routeStep: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async ({ data }: { data: Array<{ recordId: string; at: Date }> }) => {
        h.steps.push(...data);
        return { count: data.length };
      }),
      deleteMany: vi.fn(),
    },
    routeSignal: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async ({ data }: { data: Array<{ recordId: string | null; at: Date }> }) => {
        h.signals.push(...data);
        return { count: data.length };
      }),
      deleteMany: vi.fn(),
    },
    fieldVisit: { findMany: vi.fn(async () => []) },
    fieldTrip: { findMany: vi.fn(async () => h.trips) },
    branch: { findMany: vi.fn(async () => []) },
    fieldPlace: { findMany: vi.fn(async () => []) },
    routeDay: {
      upsert: vi.fn(async (args: { update: Record<string, unknown> }) => {
        h.upserts.push(args.update);
        return {};
      }),
    },
  };
  return { getDb: () => db };
});

import { ingestRoute, refreshRouteDay, routeStanding, type PointInput } from "@/lib/route/service";
import { storedOutsideAreaMinutes } from "@/lib/route/analyse";
import { GET as routeStatus } from "@/app/api/v1/route/status/route";

const IST = "Asia/Kolkata";
/** 5 Dec 2026 at hh:mm in IST. */
const ist = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 5, hh, mm) - 330 * 60_000);

const OFFICE = { lat: 12.9716, lng: 77.5946 };
const inside = (at: Date): PointInput => ({
  at,
  lat: OFFICE.lat,
  lng: OFFICE.lng,
  accuracyM: 10,
  speedMps: 0,
  isMocked: false,
  batteryPct: 80,
  activity: "still",
});
const outside = (at: Date): PointInput => ({ ...inside(at), lat: OFFICE.lat + 0.02 });

const session = (roleKey = "EMPLOYEE") =>
  ({
    source: "supabase",
    user: { id: "user-1", displayName: "Asha Rao" },
    tenant: { id: "t1", timezone: IST },
    membership: { id: "m1", roleKey },
  }) as never;

/** Stored as the server stores it, on record r1. */
function stored(p: PointInput): Point {
  return { tenantId: "t1", membershipId: "m1", recordId: "r1", ...p };
}

beforeEach(() => {
  h.policy = readWorkPolicy({
    autoCheckOut: true,
    autoCheckOutAfterMinutes: 0,
    lastCheckOutMinutes: 22 * 60,
    overtimeEnabled: true,
    overtimeReminderMinutes: 30,
  });
  h.areas = [{ ...OFFICE, radiusM: 100 }];
  // Checked in 10:00; the automatic check-out closed the day at 19:00.
  h.record = {
    id: "r1",
    tenantId: "t1",
    membershipId: "m1",
    workDate: new Date("2026-12-05T00:00:00.000Z"),
    checkInAt: ist(10),
    checkOutAt: ist(19),
    policySnapshot: { v: 2, autoCheckOut: { at: ist(19).toISOString(), afterMinutes: 0, policyVersion: 1 } },
    updatedAt: new Date("2026-12-05T13:30:00.000Z"),
    punches: [{ recordId: "r1", sequence: 1, kind: "REGULAR", checkInAt: ist(10), checkOutAt: ist(19) }],
    overtimeRequest: null,
  };
  h.points = [];
  h.trips = [];
  h.upserts = [];
  h.steps = [];
  h.signals = [];
  h.companyOn = true;
  h.reminder.mockReset();
  h.reminder.mockResolvedValue(undefined);
});

describe("routeStanding after an automatic check-out", () => {
  it("watches while the person stays inside, until the cut-off", async () => {
    h.points = [stored(inside(ist(19, 10)))];
    const standing = await routeStanding(session(), ist(19, 15));
    expect(standing.day).toBeNull();
    expect(standing.stopReason).toBeNull();
    expect(standing.watch).toEqual({ recordId: "r1", until: ist(22) });
  });

  it("watches with no after-hours points yet", async () => {
    const standing = await routeStanding(session(), ist(19, 1));
    expect(standing.watch).toEqual({ recordId: "r1", until: ist(22) });
    expect(standing.stopReason).toBeNull();
  });

  it("stops once the two latest after-hours points are both outside", async () => {
    h.points = [stored(inside(ist(19, 10))), stored(outside(ist(19, 20))), stored(outside(ist(19, 25)))];
    const standing = await routeStanding(session(), ist(19, 26));
    expect(standing.watch).toBeNull();
    expect(standing.stopReason).toBe("checked_out");
  });

  it("does not stop on one outside point", async () => {
    h.points = [stored(inside(ist(19, 10))), stored(outside(ist(19, 20)))];
    const standing = await routeStanding(session(), ist(19, 21));
    expect(standing.stopReason).toBeNull();
  });

  it("ignores points from before the automatic check-out", async () => {
    h.points = [stored(outside(ist(18, 50))), stored(outside(ist(18, 55))), stored(inside(ist(19, 5)))];
    const standing = await routeStanding(session(), ist(19, 6));
    expect(standing.stopReason).toBeNull();
  });

  it("is checked out after the cut-off", async () => {
    const standing = await routeStanding(session(), ist(22, 5));
    expect(standing.watch).toBeNull();
    expect(standing.stopReason).toBe("checked_out");
  });

  it("is checked out when overtime is off, as before", async () => {
    h.policy = { ...h.policy, overtimeEnabled: false };
    const standing = await routeStanding(session(), ist(19, 15));
    expect(standing.watch).toBeNull();
    expect(standing.stopReason).toBe("checked_out");
  });

  it("is checked out when the day was closed by the person, not automatically", async () => {
    h.record = { ...h.record!, policySnapshot: { v: 2 } };
    const standing = await routeStanding(session(), ist(19, 15));
    expect(standing.stopReason).toBe("checked_out");
  });

  it("is checked out once the day already has an overtime request", async () => {
    h.record = {
      ...h.record!,
      overtimeRequest: { id: "ot1", fromAt: ist(19), punchInAt: ist(19, 30) },
      punches: [
        ...h.record!.punches,
        { recordId: "r1", sequence: 2, kind: "OVERTIME", checkInAt: ist(19, 30), checkOutAt: ist(20, 30) },
      ],
      checkOutAt: ist(20, 30),
    };
    const standing = await routeStanding(session(), ist(20, 45));
    expect(standing.watch).toBeNull();
    expect(standing.stopReason).toBe("checked_out");
  });

  it("an owner is never watched", async () => {
    const standing = await routeStanding(session("OWNER"), ist(19, 15));
    expect(standing.watch).toBeNull();
    expect(standing.stopReason).toBe("not_enrolled");
  });
});

describe("GET /api/v1/route/status during the watch", () => {
  async function status(at: Date) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    try {
      const res = await routeStatus({} as never);
      return ((await res.json()) as { data: Record<string, unknown> }).data;
    } finally {
      vi.useRealTimers();
    }
  }

  it("says record: false after hours, so installed older builds stop, and gives the watch", async () => {
    const data = await status(ist(19, 15));
    expect(data).toMatchObject({
      record: false,
      dayOpen: false,
      stopReason: null,
      watch: { until: ist(22).toISOString() },
    });
  });

  it("says record: true while a day is open", async () => {
    h.record = {
      ...h.record!,
      checkOutAt: null,
      punches: [{ recordId: "r1", sequence: 1, kind: "REGULAR", checkInAt: ist(10), checkOutAt: null }],
    };
    const data = await status(ist(15));
    expect(data).toMatchObject({ record: true, dayOpen: true, watch: null });
  });

  it("still tells a recording phone to continue during the watch", async () => {
    const result = await ingestRoute(session(), { points: [inside(ist(19, 10))], signals: [] }, ist(19, 10));
    expect(result.tracking).toBe("continue");
  });
});

describe("ingestRoute during the watch", () => {
  it("stores a point from the window on the day", async () => {
    const result = await ingestRoute(session(), { points: [inside(ist(19, 10))], signals: [] }, ist(19, 10));
    expect(result).toMatchObject({ accepted: 1, tracking: "continue", reason: null });
    expect(h.points).toHaveLength(1);
    expect(h.points[0].recordId).toBe("r1");
  });

  it("drops a point after the cut-off", async () => {
    const result = await ingestRoute(session(), { points: [inside(ist(22, 30))], signals: [] }, ist(22, 31));
    expect(result.accepted).toBe(0);
    expect(result.tracking).toBe("stop");
    expect(h.points).toHaveLength(0);
  });

  it("still stores a window point queued offline and sent after the cut-off", async () => {
    const result = await ingestRoute(session(), { points: [inside(ist(19, 10))], signals: [] }, ist(22, 31));
    expect(result.accepted).toBe(1);
    expect(h.points[0].recordId).toBe("r1");
  });

  it("stores the after-hours points before an overtime start that arrive late", async () => {
    h.record = {
      ...h.record!,
      overtimeRequest: { id: "ot1", fromAt: ist(19), punchInAt: ist(19, 30) },
      punches: [
        ...h.record!.punches,
        { recordId: "r1", sequence: 2, kind: "OVERTIME", checkInAt: ist(19, 30), checkOutAt: null },
      ],
      checkOutAt: null,
    };
    const result = await ingestRoute(
      session(),
      { points: [inside(ist(19, 10)), inside(ist(19, 40))], signals: [] },
      ist(19, 41),
    );
    expect(result.accepted).toBe(2);
  });

  it("says stop once the batch leaves two outside points", async () => {
    h.points = [stored(inside(ist(19, 10)))];
    const result = await ingestRoute(
      session(),
      { points: [outside(ist(19, 20)), outside(ist(19, 22))], signals: [] },
      ist(19, 23),
    );
    expect(result.accepted).toBe(2);
    expect(result.tracking).toBe("stop");
    expect(result.reason).toBe("checked_out");
  });
});

describe("ingestRoute keeps nothing after the person has left (spec §4)", () => {
  const times = () => h.points.map((p) => p.at.toISOString()).sort();
  const walkHome = [
    inside(ist(19, 20)),
    outside(ist(19, 25)),
    outside(ist(19, 26)),
    outside(ist(19, 27)),
    outside(ist(19, 30)),
    outside(ist(19, 45)),
  ];

  it("stores a walk home up to the first two outside points, and no further", async () => {
    h.points = [stored(inside(ist(19, 10)))];
    const result = await ingestRoute(session(), { points: walkHome, signals: [] }, ist(19, 46));
    expect(times()).toEqual(
      [ist(19, 10), ist(19, 20), ist(19, 25), ist(19, 26)].map((d) => d.toISOString()),
    );
    expect(result.accepted).toBe(2 + 1);
    expect(result.tracking).toBe("stop");
  });

  it("stores no after-hours point from a later batch once the watch has ended", async () => {
    h.points = [stored(inside(ist(19, 10))), stored(outside(ist(19, 20))), stored(outside(ist(19, 22)))];
    const result = await ingestRoute(
      session(),
      { points: [outside(ist(19, 30)), inside(ist(19, 40))], signals: [] },
      ist(19, 41),
    );
    expect(result.accepted).toBe(0);
    expect(h.points).toHaveLength(3);
  });

  it("drops everything after the pair even when uploaded hours later, offline", async () => {
    const offline = [inside(ist(19, 5)), outside(ist(19, 10)), outside(ist(19, 11))];
    for (let m = 15; m < 170; m += 5) offline.push(outside(new Date(ist(19).getTime() + m * 60_000)));
    const result = await ingestRoute(session(), { points: offline, signals: [] }, ist(22, 30));
    expect(times()).toEqual([ist(19, 5), ist(19, 10), ist(19, 11)].map((d) => d.toISOString()));
    expect(result.accepted).toBe(3);
  });

  it("does not let points of unknown place end the watch", async () => {
    const vague = (at: Date): PointInput => ({ ...outside(at), accuracyM: 500 });
    const result = await ingestRoute(
      session(),
      { points: [outside(ist(19, 20)), vague(ist(19, 21)), outside(ist(19, 22)), inside(ist(19, 30))], signals: [] },
      ist(19, 31),
    );
    expect(result.accepted).toBe(4);
    expect(result.tracking).toBe("continue");
  });

  it("drops the steps after the pair and leaves later signals off the day", async () => {
    h.points = [stored(inside(ist(19, 10)))];
    await ingestRoute(
      session(),
      {
        points: walkHome,
        steps: [
          { at: ist(19, 24), steps: 10, headingDeg: null },
          { at: ist(19, 28), steps: 12, headingDeg: 90 },
        ],
        signals: [
          { at: ist(19, 24), kind: "RESUMED", detail: null },
          { at: ist(19, 40), kind: "LOCATION_OFF", detail: null },
        ],
      },
      ist(19, 46),
    );
    expect(h.steps.map((s) => s.at)).toEqual([ist(19, 24)]);
    expect(h.signals.map((s) => [s.at.toISOString(), s.recordId])).toEqual([
      [ist(19, 24).toISOString(), "r1"],
      [ist(19, 40).toISOString(), null],
    ]);
  });

  const overtimeRunning = () => {
    h.record = {
      ...h.record!,
      overtimeRequest: { id: "ot1", fromAt: ist(19), punchInAt: ist(20) },
      punches: [
        ...h.record!.punches,
        { recordId: "r1", sequence: 2, kind: "OVERTIME", checkInAt: ist(20), checkOutAt: null },
      ],
      checkOutAt: null,
    };
  };

  it("cuts the trip away before an overtime start: nothing after the first two outside points", async () => {
    overtimeRunning();
    h.points = [stored(inside(ist(19, 10)))];
    // Left at 19:20, came back, started overtime at 20:00; the phone uploads
    // everything after the start.
    const result = await ingestRoute(
      session(),
      {
        points: [
          outside(ist(19, 20)),
          outside(ist(19, 25)),
          outside(ist(19, 40)),
          inside(ist(19, 55)),
          inside(ist(20, 5)),
        ],
        signals: [],
      },
      ist(20, 6),
    );
    expect(times()).toEqual([ist(19, 10), ist(19, 20), ist(19, 25), ist(20, 5)].map((d) => d.toISOString()));
    expect(result.accepted).toBe(3);
  });

  it("keeps nothing from before an overtime start once the stored points already hold the pair", async () => {
    overtimeRunning();
    h.points = [stored(outside(ist(19, 20))), stored(outside(ist(19, 25)))];
    await ingestRoute(session(), { points: [inside(ist(19, 50)), inside(ist(20, 5))], signals: [] }, ist(20, 6));
    expect(times()).toEqual([ist(19, 20), ist(19, 25), ist(20, 5)].map((d) => d.toISOString()));
  });

  it("a trip away DURING overtime is not part of the cut", async () => {
    overtimeRunning();
    const result = await ingestRoute(
      session(),
      { points: [outside(ist(20, 10)), outside(ist(20, 15)), inside(ist(20, 30))], signals: [] },
      ist(20, 31),
    );
    expect(result.accepted).toBe(3);
  });

  it("keeps the points before an overtime start while the person stayed in", async () => {
    overtimeRunning();
    const result = await ingestRoute(
      session(),
      { points: [outside(ist(19, 10)), inside(ist(19, 20)), outside(ist(19, 30)), inside(ist(19, 40))], signals: [] },
      ist(20, 41),
    );
    expect(result.accepted).toBe(4);
  });

  it("cuts steps of the pre-overtime window after the pair", async () => {
    overtimeRunning();
    await ingestRoute(
      session(),
      {
        points: [outside(ist(19, 20)), outside(ist(19, 25)), inside(ist(20, 5))],
        steps: [
          { at: ist(19, 22), steps: 5, headingDeg: null },
          { at: ist(19, 50), steps: 9, headingDeg: null },
          { at: ist(20, 5), steps: 3, headingDeg: null },
        ],
        signals: [],
      },
      ist(20, 6),
    );
    expect(h.steps.map((s) => s.at)).toEqual([ist(19, 22), ist(20, 5)]);
  });
});

describe("the overtime reminder", () => {
  it("is sent once, after the reminder delay, while the person is inside", async () => {
    await ingestRoute(session(), { points: [inside(ist(19, 20))], signals: [] }, ist(19, 20));
    expect(h.reminder).not.toHaveBeenCalled();

    await ingestRoute(session(), { points: [inside(ist(19, 31))], signals: [] }, ist(19, 31));
    expect(h.reminder).toHaveBeenCalledTimes(1);
    expect(h.reminder).toHaveBeenCalledWith("t1", "user-1");
    const snapshot = h.record!.policySnapshot as Record<string, unknown>;
    expect(snapshot.overtimeReminderAt).toBe(ist(19, 31).toISOString());
    // Everything already in the snapshot is kept.
    expect(snapshot.v).toBe(2);
    expect(snapshot.autoCheckOut).toEqual({ at: ist(19).toISOString(), afterMinutes: 0, policyVersion: 1 });

    await ingestRoute(session(), { points: [inside(ist(19, 40))], signals: [] }, ist(19, 40));
    expect(h.reminder).toHaveBeenCalledTimes(1);
  });

  it("is not sent when the latest point is outside", async () => {
    await ingestRoute(session(), { points: [outside(ist(19, 35))], signals: [] }, ist(19, 35));
    expect(h.reminder).not.toHaveBeenCalled();
  });

  it("is not sent when overtime has already started", async () => {
    h.record = {
      ...h.record!,
      overtimeRequest: { id: "ot1", fromAt: ist(19), punchInAt: ist(19, 30) },
      punches: [
        ...h.record!.punches,
        { recordId: "r1", sequence: 2, kind: "OVERTIME", checkInAt: ist(19, 30), checkOutAt: null },
      ],
      checkOutAt: null,
    };
    await ingestRoute(session(), { points: [inside(ist(19, 40))], signals: [] }, ist(19, 40));
    expect(h.reminder).not.toHaveBeenCalled();
  });

  it("a failure sending it does not fail the upload", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.reminder.mockRejectedValue(new Error("push down"));
    const result = await ingestRoute(session(), { points: [inside(ist(19, 31))], signals: [] }, ist(19, 31));
    expect(result.accepted).toBe(1);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[overtime\]/), expect.anything());
    log.mockRestore();
  });
});

describe("the day's route summary", () => {
  it("leaves after-hours points out of the analysis", async () => {
    h.points = [stored(inside(ist(18, 50))), stored(inside(ist(19, 30))), stored(inside(ist(19, 40)))];
    await refreshRouteDay("t1", "r1", ist(19, 45));
    const day = h.upserts.at(-1)!;
    expect(day.pointCount).toBe(1);
    expect(day.lastAt).toEqual(ist(18, 50));
  });

  it("stores the minutes outside the area during the shift, field trips excluded", async () => {
    // Inside every 5 minutes from 10:00, outside 14:00–15:00; a field trip
    // covers 14:30–15:00, so 30 minutes outside count.
    const points: Point[] = [];
    for (let t = ist(10).getTime(); t < ist(19).getTime(); t += 5 * 60_000) {
      const at = new Date(t);
      const out = at >= ist(14) && at < ist(15);
      points.push(stored(out ? outside(at) : inside(at)));
    }
    h.points = points;
    h.trips = [{ startedAt: ist(14, 30), endedAt: ist(15) }];
    await refreshRouteDay("t1", "r1", ist(19, 30));
    const summary = h.upserts.at(-1)!.summary;
    expect(storedOutsideAreaMinutes(summary)).toBe(30);
  });

  it("does not count overtime punches as outside time", async () => {
    h.record = {
      ...h.record!,
      overtimeRequest: { id: "ot1", fromAt: ist(19), punchInAt: ist(19, 30) },
      punches: [
        ...h.record!.punches,
        { recordId: "r1", sequence: 2, kind: "OVERTIME", checkInAt: ist(19, 30), checkOutAt: ist(20, 30) },
      ],
      checkOutAt: ist(20, 30),
    };
    h.points = [stored(inside(ist(18, 55))), stored(outside(ist(19, 35))), stored(outside(ist(19, 40)))];
    await refreshRouteDay("t1", "r1", ist(21));
    expect(storedOutsideAreaMinutes(h.upserts.at(-1)!.summary)).toBe(0);
  });

  it("reads an older summary without the field as unknown", () => {
    expect(storedOutsideAreaMinutes({ v: 1, segments: [], flags: [] })).toBeNull();
    expect(storedOutsideAreaMinutes(null)).toBeNull();
    expect(storedOutsideAreaMinutes({ v: 1, segments: [], flags: [], outsideAreaMinutes: 12 })).toBe(12);
  });
});
