/**
 * Starting and ending overtime at check-in and check-out (spec
 * 2026-12-05-overtime-design §6.4, §6.5, §6.10), on the web and the phone.
 *
 * - resolveOvertimeAtCheckIn: the one decision both the web action and the
 *   phone's punch API take. A day closed by the automatic check-out, with
 *   overtime on, inside the area and inside the window, starts overtime;
 *   outside is refused; anything else leaves today's check-in alone.
 * - todayOvertime: what the check-in card and the phone show.
 * - checkInAction / checkOutAction and POST /api/v1/attendance/punch, with
 *   the database and everything around it stubbed (no database is
 *   touched): overtime starts even with `multiple_punch` off, the old
 *   "day-closed" answer is unchanged without it, and checking out of an
 *   overtime punch finishes the overtime.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { formatClockTime } from "@/lib/attendance/policy";
import {
  readWorkPolicy,
  resolveOvertimeAtCheckIn,
  todayOvertime,
  type WorkPolicy,
} from "@/lib/overtime/policy";

const TZ = "Asia/Kolkata";
/** 10:00 IST on 5 Dec 2026. */
const CHECK_IN = new Date("2026-12-05T04:30:00.000Z");
/** 19:00 IST, the shift end: where the automatic check-out closed the day. */
const AUTO_OUT = new Date("2026-12-05T13:30:00.000Z");
/** 19:30 IST. */
const NOW = new Date("2026-12-05T14:00:00.000Z");
/** 22:00 IST, the last check-out time. */
const CUTOFF = new Date("2026-12-05T16:30:00.000Z");
const SHIFT = { startMinutes: 600, endMinutes: 1140 };

const ON: WorkPolicy = readWorkPolicy({
  autoCheckOut: true,
  lastCheckOutMinutes: 22 * 60,
  overtimeEnabled: true,
});

const autoClosed = {
  checkInAt: CHECK_IN,
  checkOutAt: AUTO_OUT,
  policySnapshot: { autoCheckOut: { at: AUTO_OUT.toISOString(), afterMinutes: 0, policyVersion: 1 } },
};

const decide = (over: Partial<Parameters<typeof resolveOvertimeAtCheckIn>[0]> = {}) =>
  resolveOvertimeAtCheckIn({
    policy: ON,
    geofenceOn: true,
    roleKey: "EMPLOYEE",
    record: autoClosed,
    hasOvertime: false,
    outcome: "INSIDE",
    now: NOW,
    timezone: TZ,
    ...over,
  });

describe("resolveOvertimeAtCheckIn", () => {
  it("starts overtime on a day the automatic check-out closed, inside the area", () => {
    const r = decide();
    expect(r.intent).toEqual({ kind: "start", from: AUTO_OUT, until: CUTOFF });
    expect(r.window).toEqual({ from: AUTO_OUT, until: CUTOFF });
  });

  it("refuses outside the area, saying why", () => {
    expect(decide({ outcome: "OUTSIDE" }).intent).toEqual({
      kind: "refuse",
      error: "You're not inside the work area, so overtime can't start.",
    });
    expect(decide({ outcome: "UNCONFIRMED" }).intent.kind).toBe("refuse");
  });

  it("leaves the check-in alone with overtime off", () => {
    expect(decide({ policy: readWorkPolicy({ autoCheckOut: true, lastCheckOutMinutes: 1320 }) }).intent).toEqual({
      kind: "none",
    });
  });

  it("leaves a day the person checked out of themselves alone", () => {
    expect(
      decide({ record: { checkInAt: CHECK_IN, checkOutAt: AUTO_OUT, policySnapshot: null } }).intent,
    ).toEqual({ kind: "none" });
  });

  it("leaves the check-in alone without a cut-off (no last check-out time)", () => {
    const r = decide({ policy: { ...ON, lastCheckOutMinutes: null } });
    expect(r.intent).toEqual({ kind: "none" });
    expect(r.window).toBeNull();
  });

  it("leaves a night shift without a cut-off alone", () => {
    // In at 22:00, the last check-out time 21:00: the next one is 23 hours
    // on, past the longest visit, so the day has no cut-off.
    const nightIn = new Date("2026-12-05T16:30:00.000Z");
    const nightOut = new Date("2026-12-06T00:30:00.000Z");
    const r = decide({
      policy: { ...ON, lastCheckOutMinutes: 21 * 60 },
      record: {
        checkInAt: nightIn,
        checkOutAt: nightOut,
        policySnapshot: { autoCheckOut: { at: nightOut.toISOString(), afterMinutes: 0, policyVersion: 1 } },
      },
      now: new Date("2026-12-06T01:00:00.000Z"),
    });
    expect(r.intent).toEqual({ kind: "none" });
  });

  it("never gives an owner overtime", () => {
    expect(decide({ roleKey: "OWNER" }).intent).toEqual({ kind: "none" });
  });

  it("leaves a first check-in of the day alone", () => {
    expect(decide({ record: null }).intent).toEqual({ kind: "none" });
  });

  it("refuses a second overtime on the same day", () => {
    expect(decide({ hasOvertime: true }).intent.kind).toBe("refuse");
  });

  it("treats overtime as off while the Permitted-area check is off (I6)", () => {
    // Stored on, but without the area check nothing can be judged inside:
    // the old check-in answer stands, never the overtime refusal.
    expect(decide({ geofenceOn: false }).intent).toEqual({ kind: "none" });
    expect(decide({ geofenceOn: false, outcome: "UNCONFIRMED" }).intent).toEqual({ kind: "none" });
  });
});

describe("todayOvertime", () => {
  const base = {
    policy: ON,
    geofenceOn: true,
    roleKey: "EMPLOYEE",
    record: { ...autoClosed, punches: [{ checkInAt: CHECK_IN, checkOutAt: AUTO_OUT, kind: "REGULAR" as const }] },
    request: null,
    shift: SHIFT,
    timezone: TZ,
    now: NOW,
  };

  it("can start after the automatic check-out, inside the window", () => {
    const t = todayOvertime(base);
    expect(t).toMatchObject({
      enabled: true,
      canStart: true,
      running: false,
      window: { from: AUTO_OUT.toISOString(), until: CUTOFF.toISOString() },
      request: null,
      dayCountedBy: "SHIFT",
      personalEndAt: AUTO_OUT.toISOString(),
      dayStatus: null,
    });
  });

  it("can't start for an owner, or with overtime off", () => {
    expect(todayOvertime({ ...base, roleKey: "OWNER" }).canStart).toBe(false);
    const off = todayOvertime({ ...base, policy: readWorkPolicy({}) });
    expect(off).toMatchObject({ enabled: false, canStart: false, window: null });
  });

  it("is off while the Permitted-area check is off, though stored on (I6)", () => {
    const off = todayOvertime({ ...base, geofenceOn: false });
    expect(off).toMatchObject({ enabled: false, canStart: false, window: null, running: false });
  });

  it("is running while the overtime punch is open, from the automatic check-out", () => {
    const t = todayOvertime({
      ...base,
      record: {
        checkInAt: CHECK_IN,
        checkOutAt: null,
        policySnapshot: autoClosed.policySnapshot,
        punches: [
          { checkInAt: CHECK_IN, checkOutAt: AUTO_OUT, kind: "REGULAR" as const },
          { checkInAt: NOW, checkOutAt: null, kind: "OVERTIME" as const },
        ],
      },
      request: {
        id: "req-1",
        status: "PENDING" as const,
        fromAt: AUTO_OUT,
        toAt: null,
        insideMinutes: null,
        approvedMinutes: null,
      },
    });
    expect(t).toMatchObject({
      canStart: false,
      running: true,
      window: { from: AUTO_OUT.toISOString(), until: CUTOFF.toISOString() },
      request: { id: "req-1", status: "PENDING", fromAt: AUTO_OUT.toISOString(), toAt: null },
    });
  });

  it("gives the personal end and the day status when days are counted by hours", () => {
    // In at 11:00 (an hour late) on a 10–19 shift: the day ends at 20:00.
    const lateIn = new Date("2026-12-05T05:30:00.000Z");
    const hours = { ...ON, dayCountedBy: "HOURS" as const };
    const short = todayOvertime({
      ...base,
      policy: hours,
      record: { checkInAt: lateIn, checkOutAt: null, policySnapshot: null, punches: [{ checkInAt: lateIn, checkOutAt: null }] },
    });
    expect(short.personalEndAt).toBe("2026-12-05T14:30:00.000Z");
    expect(short.dayStatus).toBe("SHORT");
    const full = todayOvertime({
      ...base,
      policy: hours,
      now: new Date("2026-12-05T15:00:00.000Z"),
      record: {
        checkInAt: lateIn,
        checkOutAt: new Date("2026-12-05T14:30:00.000Z"),
        policySnapshot: null,
        punches: [{ checkInAt: lateIn, checkOutAt: new Date("2026-12-05T14:30:00.000Z") }],
      },
    });
    expect(full.dayStatus).toBe("FULL");
  });

  it("has no personal end or day status before check-in", () => {
    const t = todayOvertime({ ...base, policy: { ...ON, dayCountedBy: "HOURS" }, record: null });
    expect(t).toMatchObject({ canStart: false, personalEndAt: null, dayStatus: null, running: false });
  });
});

/* ------------------------------------------------------------------------
 * The web action and the phone route, with the database stubbed.
 * --------------------------------------------------------------------- */

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  policy: {} as Record<string, unknown>,
  roleKey: "EMPLOYEE",
  multiplePunch: false,
  geofence: true,
  existing: null as Record<string, unknown> | null,
  /** The person's latest earlier day (the work date before today's). */
  earlier: null as Record<string, unknown> | null,
  requestCount: 0,
  request: null as Record<string, unknown> | null,
  openPunch: null as Record<string, unknown> | null,
  finishFails: false,
  context: null as unknown,
  writes: [] as Array<{ op: string; args: unknown }>,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(async () => {}),
  recordSystemAuditEvent: vi.fn(async () => {}),
}));
vi.mock("@/lib/notifications", () => ({
  notify: {
    attendanceException: vi.fn(async () => {}),
    overtimeStarted: vi.fn(async () => {}),
  },
}));
vi.mock("@/lib/actions/raise", () => ({
  clearActionRequest: vi.fn(async () => {}),
  raiseAttendanceException: vi.fn(async () => {}),
  SUBJECT: { attendance: "attendance_record", overtime: "overtime_request" },
}));
vi.mock("@/lib/actions/service", () => ({
  raiseActionRequest: vi.fn(async () => {}),
  resolveActionRequest: vi.fn(async () => {}),
}));
vi.mock("@/lib/policies", () => ({
  getPolicy: vi.fn(async () => h.policy),
  getPolicyVersion: vi.fn(async () => 1),
}));
vi.mock("@/lib/authz/entitlements", () => ({ loadEntitlements: vi.fn(async () => ({})) }));
vi.mock("@/lib/authz/flags", () => ({
  evaluateAccess: vi.fn((i: { feature?: string }) => ({
    allowed:
      i.feature === "multiple_punch" ? h.multiplePunch : i.feature === "geofence" ? h.geofence : false,
  })),
  isFeatureOn: vi.fn(() => false),
}));
vi.mock("@/lib/attendance/auto-checkout", () => ({ settleAutoCheckOuts: vi.fn(async () => []) }));
vi.mock("@/lib/attendance/service", () => ({
  loadAttendanceContext: vi.fn(async () => h.context),
  loadAttendancePolicyMeta: vi.fn(async () => ({ radiusM: 100, version: 1 })),
}));
vi.mock("@/lib/attendance/work-calendar", () => ({ loadWorkCalendar: vi.fn(async () => null) }));
vi.mock("@/lib/attendance/calendar", () => ({
  dateKey: (d: Date) => d.toISOString().slice(0, 10),
  offDayOn: () => null,
  personWeeklyOff: () => [],
}));
vi.mock("@/lib/performance/award", () => ({
  awardForCheckIn: vi.fn(async () => {}),
  awardForCheckOut: vi.fn(async () => {}),
}));
vi.mock("@/lib/field-visits/service", () => ({ endFieldWorkAtCheckOut: vi.fn(async () => {}) }));

function session() {
  return {
    user: { id: "user-1", displayName: "Asha Rao", email: null, isPlatformAdmin: false },
    tenant: { id: "t-1", slug: "acme", name: "Acme", timezone: TZ },
    membership: { id: "m-1", roleKey: h.roleKey, roleName: h.roleKey, employeeCode: null },
    permissions: new Set<string>(),
    source: "dev-fixture",
  };
}

vi.mock("@/lib/authz/guard", () => ({
  checkAccess: vi.fn(async () => ({ session: session(), decision: { allowed: true } })),
}));

vi.mock("@/lib/overtime/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/overtime/service")>()),
  startOvertime: vi.fn(async () => ({ punchId: "p-ot", requestId: "req-1" })),
  finishOvertime: vi.fn(async () => {
    if (h.finishFails) throw new Error("route points unavailable");
  }),
}));

const BRANCH = { id: "br-1", name: "Office", lat: 19.07, lng: 72.87, radiusM: 100, isActive: true };
const M_PER_DEG = (6_371_000 * Math.PI) / 180;
const INSIDE = { lat: BRANCH.lat, lng: BRANCH.lng, accuracyM: 10 };
const OUTSIDE = { lat: BRANCH.lat + 2000 / M_PER_DEG, lng: BRANCH.lng, accuracyM: 10 };

vi.mock("@/lib/db", () => {
  const record = (op: string) =>
    vi.fn(async (args: unknown) => {
      h.writes.push({ op, args });
      return { id: "rec-new", workDate: new Date("2026-12-05T00:00:00.000Z"), punches: [] };
    });
  const db: Row = {
    attendanceRecord: {
      findUnique: vi.fn(async () => h.existing),
      findFirst: vi.fn(async (args: { where: Row }) => {
        // Older work dates: the phone's "unclosed earlier day" lookup (it
        // asks for checkOutAt null) and the overtime's earlier-day lookup.
        const workDate = args.where.workDate;
        if (workDate && typeof workDate === "object" && "lt" in workDate) {
          if (!h.earlier) return null;
          if ("checkOutAt" in args.where) return h.earlier.checkOutAt == null ? h.earlier : null;
          return h.earlier;
        }
        return h.existing;
      }),
      update: record("attendanceRecord.update"),
      upsert: record("attendanceRecord.upsert"),
      create: record("attendanceRecord.create"),
    },
    attendancePunch: {
      count: vi.fn(async () => 1),
      findFirst: vi.fn(async () => h.openPunch),
      findMany: vi.fn(async () => []),
      create: record("attendancePunch.create"),
      update: record("attendancePunch.update"),
      upsert: record("attendancePunch.upsert"),
    },
    overtimeRequest: {
      count: vi.fn(async () => h.requestCount),
      findFirst: vi.fn(async () => h.request),
    },
    leaveRequest: { findFirst: vi.fn(async () => null) },
    shift: { findFirst: vi.fn(async () => null) },
    tenantMembership: { findUnique: vi.fn(async () => ({ hasOwnWeeklyOff: false, weeklyOffDays: [] })) },
    branch: { count: vi.fn(async () => 1), findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (arg: unknown) =>
      typeof arg === "function" ? (arg as (tx: unknown) => unknown)(db) : Promise.all(arg as unknown[]),
    ),
  };
  return { getDb: () => db };
});

vi.mock("@/lib/auth/api-auth", async () => {
  const { getDb } = await import("@/lib/db");
  return {
    resolveApiAuth: vi.fn(async () => ({
      ok: true,
      db: getDb(),
      session: session(),
      membership: {
        id: "m-1",
        branch: BRANCH,
        canCheckInAtAnyBranch: false,
        shift: { id: "s-1", name: "Day", startMinutes: 600, endMinutes: 1140, graceMinutes: 15 },
      },
    })),
    apiAuthError: vi.fn(),
  };
});

const DAY_CLOSED = (at: Date) =>
  `You already checked out at ${formatClockTime(at, TZ)}. Your company records one check-in per day, so this one can't be added. Ask your manager if you worked again today.`;

function context(over: Row = {}) {
  return {
    timezone: TZ,
    homeBranch: { id: BRANCH.id, name: BRANCH.name, lat: BRANCH.lat, lng: BRANCH.lng, radiusM: 100 },
    branches: [{ id: BRANCH.id, name: BRANCH.name, lat: BRANCH.lat, lng: BRANCH.lng, radiusM: 100 }],
    canCheckInAtAnyBranch: false,
    branchMissing: false,
    shift: { name: "Day", startMinutes: 600, endMinutes: 1140, graceMinutes: 15 },
    locationRequired: true,
    multiplePunchAllowed: false,
    today: null,
    ...over,
  };
}

const existingAutoClosed = () => ({
  id: "rec-1",
  tenantId: "t-1",
  membershipId: "m-1",
  workDate: new Date("2026-12-05T00:00:00.000Z"),
  ...autoClosed,
  reviewStatus: "NONE",
  conflictNote: null,
  checkInLat: null,
  checkInLng: null,
  checkInOutcome: "INSIDE",
  checkOutLat: null,
  checkOutLng: null,
  punches: [{ id: "p-1", sequence: 1, kind: "REGULAR", checkInAt: CHECK_IN, checkOutAt: AUTO_OUT }],
});

async function overtimeService() {
  return import("@/lib/overtime/service");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.policy = { autoCheckOut: true, lastCheckOutMinutes: 22 * 60, overtimeEnabled: true };
  h.roleKey = "EMPLOYEE";
  h.multiplePunch = false;
  h.geofence = true;
  h.existing = existingAutoClosed();
  h.earlier = null;
  h.requestCount = 0;
  h.request = null;
  h.openPunch = null;
  h.finishFails = false;
  h.context = context();
  h.writes = [];
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("checkInAction and overtime", () => {
  it("starts overtime after the automatic check-out, inside, even with multiple_punch off", async () => {
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    const result = await checkInAction({ coords: INSIDE });
    expect(result).toEqual({
      ok: true,
      message: `Overtime started at ${formatClockTime(NOW, TZ)}`,
      detail: "Your manager has been told. Check out when you finish.",
    });
    expect(startOvertime).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startOvertime).mock.calls[0][1]).toMatchObject({
      recordId: "rec-1",
      at: NOW,
      from: AUTO_OUT,
      branchId: "br-1",
      coords: INSIDE,
      clientAt: null,
      offline: false,
    });
    // Nothing else is written: no new visit, no reopened day of its own.
    expect(h.writes).toEqual([]);
  });

  it("marks an overtime check-in queued offline as captured offline", async () => {
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    const tapped = new Date(NOW.getTime() - 5 * 60_000);
    await checkInAction({ coords: INSIDE, clientCapturedAt: tapped.toISOString() });
    expect(vi.mocked(startOvertime).mock.calls[0][1]).toMatchObject({
      at: tapped,
      clientAt: tapped,
      offline: true,
    });
  });

  it("refuses outside the area, with the overtime message and nothing written", async () => {
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    const result = await checkInAction({ coords: OUTSIDE });
    expect(result).toEqual({
      ok: false,
      error: "You're not inside the work area, so overtime can't start.",
    });
    expect(startOvertime).not.toHaveBeenCalled();
    expect(h.writes).toEqual([]);
  });

  it("keeps the old day-closed answer with overtime off", async () => {
    h.policy = { autoCheckOut: true, lastCheckOutMinutes: 22 * 60 };
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    expect(await checkInAction({ coords: INSIDE })).toEqual({ ok: false, error: DAY_CLOSED(AUTO_OUT) });
    expect(startOvertime).not.toHaveBeenCalled();
  });

  it("keeps the old answer on a day the person checked out of themselves", async () => {
    h.existing = { ...existingAutoClosed(), policySnapshot: null };
    const { checkInAction } = await import("@/lib/attendance/actions");
    expect(await checkInAction({ coords: INSIDE })).toEqual({ ok: false, error: DAY_CLOSED(AUTO_OUT) });
  });

  it("keeps the old answer when the day has no cut-off", async () => {
    h.policy = { autoCheckOut: true, lastCheckOutMinutes: null, overtimeEnabled: true };
    const { checkInAction } = await import("@/lib/attendance/actions");
    expect(await checkInAction({ coords: INSIDE })).toEqual({ ok: false, error: DAY_CLOSED(AUTO_OUT) });
  });

  it("keeps the old answer for an owner", async () => {
    h.roleKey = "OWNER";
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    expect(await checkInAction({ coords: INSIDE })).toEqual({ ok: false, error: DAY_CLOSED(AUTO_OUT) });
    expect(startOvertime).not.toHaveBeenCalled();
  });

  it("says when the day ends for a late arrival when days are counted by hours", async () => {
    // In at 11:00, an hour after the 10:00 start (grace 15).
    vi.setSystemTime(new Date("2026-12-05T05:30:00.000Z"));
    h.existing = null;
    h.policy = { dayCountedBy: "HOURS" };
    const { checkInAction } = await import("@/lib/attendance/actions");
    const result = await checkInAction({ coords: INSIDE });
    expect(result).toMatchObject({
      ok: true,
      detail: `Late by 60 min · your day ends at ${formatClockTime(new Date("2026-12-05T14:30:00.000Z"), TZ)}.`,
    });
  });

  it("keeps the shift-mode late message", async () => {
    vi.setSystemTime(new Date("2026-12-05T05:30:00.000Z"));
    h.existing = null;
    h.policy = {};
    const { checkInAction } = await import("@/lib/attendance/actions");
    expect(await checkInAction({ coords: INSIDE })).toMatchObject({
      ok: true,
      detail: "Late by 60 min · sent for review.",
    });
  });
});

describe("checkOutAction and overtime", () => {
  const END = new Date("2026-12-05T15:15:00.000Z"); // 20:45 IST

  beforeEach(() => {
    vi.setSystemTime(END);
    const record = { ...existingAutoClosed(), checkOutAt: null };
    h.openPunch = { id: "p-ot", kind: "OVERTIME", sequence: 2, checkInAt: NOW, checkOutAt: null, record };
    h.request = { id: "req-1", status: "PENDING", insideMinutes: 75 };
  });

  it("finishes the overtime and says how much overtime was recorded", async () => {
    const { checkOutAction } = await import("@/lib/attendance/actions");
    const { finishOvertime } = await overtimeService();
    const result = await checkOutAction({ coords: INSIDE });
    expect(finishOvertime).toHaveBeenCalledWith("t-1", "req-1", END, "PERSON");
    expect(result).toEqual({
      ok: true,
      message: `Overtime ended at ${formatClockTime(END, TZ)}`,
      detail: "1:15 of overtime recorded. Waiting for approval.",
    });
  });

  it("says Approved when it was approved while running", async () => {
    h.request = { id: "req-1", status: "APPROVED", insideMinutes: 75 };
    const { checkOutAction } = await import("@/lib/attendance/actions");
    expect(await checkOutAction({ coords: INSIDE })).toMatchObject({
      detail: "1:15 of overtime recorded. Approved.",
    });
  });

  it("says it was not approved when it was rejected while running", async () => {
    h.request = { id: "req-1", status: "REJECTED", insideMinutes: 75 };
    const { checkOutAction } = await import("@/lib/attendance/actions");
    expect(await checkOutAction({ coords: INSIDE })).toMatchObject({
      detail: "1:15 of overtime recorded. It was not approved.",
    });
  });

  it("still checks out when finishing the overtime fails", async () => {
    h.finishFails = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { checkOutAction } = await import("@/lib/attendance/actions");
    expect(await checkOutAction({ coords: INSIDE })).toEqual({
      ok: true,
      message: `Overtime ended at ${formatClockTime(END, TZ)}`,
      detail: "Your overtime is recorded.",
    });
    expect(errors.mock.calls[0][0]).toContain("[overtime]");
    errors.mockRestore();
  });

  it("leaves a regular check-out as it was", async () => {
    h.openPunch = { ...(h.openPunch as Row), kind: "REGULAR" };
    const { checkOutAction } = await import("@/lib/attendance/actions");
    const { finishOvertime } = await overtimeService();
    expect(await checkOutAction({ coords: INSIDE })).toEqual({
      ok: true,
      message: `Checked out at ${formatClockTime(END, TZ)}`,
      detail: "Your hours for today are recorded.",
    });
    expect(finishOvertime).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/attendance/punch and overtime", () => {
  async function punch(body: Row) {
    const { POST } = await import("@/app/api/v1/attendance/punch/route");
    const req = { json: async () => body } as unknown as Parameters<typeof POST>[0];
    const res = await POST(req);
    return { status: res.status, body: (await res.json()) as Row };
  }
  const at = (c: { lat: number; lng: number }) => ({ latitude: c.lat, longitude: c.lng, accuracy: 10 });

  it("starts overtime from the phone with the same decision, multiple_punch off", async () => {
    const { startOvertime } = await overtimeService();
    const fixAt = NOW.getTime() - 3_000; // the phone sends its location fix time
    const { status, body } = await punch({ action: "check-in", ...at(INSIDE), timestamp: fixAt });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.message).toBe(
      `Overtime started at ${formatClockTime(NOW, TZ)}. Your manager has been told. Check out when you finish.`,
    );
    expect(vi.mocked(startOvertime).mock.calls[0][1]).toMatchObject({
      recordId: "rec-1",
      at: NOW,
      from: AUTO_OUT,
      branchId: "br-1",
      // An online punch, as regular phone punches are stored.
      clientAt: new Date(fixAt),
      offline: false,
    });
  });

  it("refuses outside the area with 409", async () => {
    const { startOvertime } = await overtimeService();
    const { status, body } = await punch({ action: "check-in", ...at(OUTSIDE) });
    expect(status).toBe(409);
    expect(body).toEqual({ ok: false, error: "You're not inside the work area, so overtime can't start." });
    expect(startOvertime).not.toHaveBeenCalled();
  });

  it("keeps the old one-check-in answer with overtime off", async () => {
    h.policy = { autoCheckOut: true, lastCheckOutMinutes: 22 * 60 };
    const { status, body } = await punch({ action: "check-in", ...at(INSIDE) });
    expect(status).toBe(409);
    expect(body.error).toBe(DAY_CLOSED(AUTO_OUT));
  });

  it("tells a late arrival when the day ends when days are counted by hours", async () => {
    vi.setSystemTime(new Date("2026-12-05T05:30:00.000Z")); // 11:00, an hour late
    h.existing = null;
    h.policy = { dayCountedBy: "HOURS" };
    const { body } = await punch({ action: "check-in", ...at(INSIDE) });
    expect(body.message).toContain(
      `Late by 60 min · your day ends at ${formatClockTime(new Date("2026-12-05T14:30:00.000Z"), TZ)}.`,
    );
    h.policy = {};
    const shiftMode = await punch({ action: "check-in", ...at(INSIDE) });
    expect(shiftMode.body.message).not.toContain("your day ends");
  });

  it("finishes the overtime when the phone checks out of it", async () => {
    const END = new Date("2026-12-05T15:15:00.000Z");
    vi.setSystemTime(END);
    h.existing = { ...existingAutoClosed(), checkOutAt: null };
    h.openPunch = { id: "p-ot", kind: "OVERTIME", sequence: 2, checkInAt: NOW, checkOutAt: null };
    h.request = { id: "req-1", status: "PENDING", insideMinutes: 75 };
    const { finishOvertime } = await overtimeService();
    const { status, body } = await punch({ action: "check-out", ...at(INSIDE) });
    expect(status).toBe(200);
    expect(finishOvertime).toHaveBeenCalledWith("t-1", "req-1", END, "PERSON");
    expect(body.message).toBe(
      `Overtime ended at ${formatClockTime(END, TZ)}. 1:15 of overtime recorded. Waiting for approval.`,
    );
  });
});

/* ------------------------------------------------------------------------
 * Final review I6: overtime is off while the Permitted-area check is off.
 * --------------------------------------------------------------------- */

describe("check-in on an auto-closed day with the Permitted-area check off (I6)", () => {
  beforeEach(() => {
    h.geofence = false;
    h.multiplePunch = true;
    h.context = context({ locationRequired: false, multiplePunchAllowed: true });
  });

  it("web: a second visit opens as before, no overtime and no refusal", async () => {
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    const result = await checkInAction({ coords: OUTSIDE });
    expect(result.ok).toBe(true);
    expect(startOvertime).not.toHaveBeenCalled();
    expect(h.writes.map((w) => w.op)).toContain("attendancePunch.create");
  });

  it("phone: the same", async () => {
    const { POST } = await import("@/app/api/v1/attendance/punch/route");
    const { startOvertime } = await overtimeService();
    const res = await POST({
      json: async () => ({ action: "check-in", latitude: OUTSIDE.lat, longitude: OUTSIDE.lng, accuracy: 10 }),
    } as unknown as Parameters<typeof POST>[0]);
    const body = (await res.json()) as Row;
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(startOvertime).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------
 * Final review I1: after midnight, yesterday's overtime window still runs.
 * --------------------------------------------------------------------- */

describe("overtime after midnight, with a 01:00 cut-off (I1)", () => {
  /** 00:15 IST on 6 Dec: yesterday's cut-off (01:00) is still to come. */
  const PAST_MIDNIGHT = new Date("2026-12-05T18:45:00.000Z");
  /** 00:40 IST on 6 Dec. */
  const LATER = new Date("2026-12-05T19:10:00.000Z");

  beforeEach(() => {
    vi.setSystemTime(PAST_MIDNIGHT);
    h.policy = { autoCheckOut: true, lastCheckOutMinutes: 60, overtimeEnabled: true };
    h.existing = null; // nothing on today's (6 Dec) work date yet
    h.earlier = existingAutoClosed(); // 5 Dec, closed at 19:00 by the auto check-out
  });

  it("web: starts overtime on yesterday's day instead of opening a new one", async () => {
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    const result = await checkInAction({ coords: INSIDE });
    expect(result).toEqual({
      ok: true,
      message: `Overtime started at ${formatClockTime(PAST_MIDNIGHT, TZ)}`,
      detail: "Your manager has been told. Check out when you finish.",
    });
    expect(vi.mocked(startOvertime).mock.calls[0][1]).toMatchObject({
      recordId: "rec-1",
      at: PAST_MIDNIGHT,
      from: AUTO_OUT,
    });
    expect(h.writes).toEqual([]);
  });

  it("web: refuses outside the area, as on the day itself", async () => {
    const { checkInAction } = await import("@/lib/attendance/actions");
    expect(await checkInAction({ coords: OUTSIDE })).toEqual({
      ok: false,
      error: "You're not inside the work area, so overtime can't start.",
    });
  });

  it("web: opens a new day once yesterday's cut-off has passed", async () => {
    h.policy = { autoCheckOut: true, lastCheckOutMinutes: 22 * 60, overtimeEnabled: true };
    const { checkInAction } = await import("@/lib/attendance/actions");
    const { startOvertime } = await overtimeService();
    const result = await checkInAction({ coords: INSIDE });
    expect(result.ok).toBe(true);
    expect(startOvertime).not.toHaveBeenCalled();
    expect(h.writes.map((w) => w.op)).toContain("attendanceRecord.upsert");
  });

  it("web: checking out ends the overtime on yesterday's day", async () => {
    vi.setSystemTime(LATER);
    const record = { ...existingAutoClosed(), checkOutAt: null };
    h.openPunch = { id: "p-ot", kind: "OVERTIME", sequence: 2, checkInAt: PAST_MIDNIGHT, checkOutAt: null, record };
    h.request = { id: "req-1", status: "PENDING", insideMinutes: 25 };
    const { checkOutAction } = await import("@/lib/attendance/actions");
    const { finishOvertime } = await overtimeService();
    expect(await checkOutAction({ coords: INSIDE })).toMatchObject({
      ok: true,
      message: `Overtime ended at ${formatClockTime(LATER, TZ)}`,
    });
    expect(finishOvertime).toHaveBeenCalledWith("t-1", "req-1", LATER, "PERSON");
  });

  async function punch(body: Row) {
    const { POST } = await import("@/app/api/v1/attendance/punch/route");
    const res = await POST({ json: async () => body } as unknown as Parameters<typeof POST>[0]);
    return { status: res.status, body: (await res.json()) as Row };
  }

  it("phone: starts overtime on yesterday's day with the same decision", async () => {
    const { startOvertime } = await overtimeService();
    const { status, body } = await punch({
      action: "check-in",
      latitude: INSIDE.lat,
      longitude: INSIDE.lng,
      accuracy: 10,
    });
    expect(status).toBe(200);
    expect(body.message).toBe(
      `Overtime started at ${formatClockTime(PAST_MIDNIGHT, TZ)}. Your manager has been told. Check out when you finish.`,
    );
    expect(vi.mocked(startOvertime).mock.calls[0][1]).toMatchObject({ recordId: "rec-1", from: AUTO_OUT });
  });

  it("phone: checking out finds the open overtime on yesterday's day", async () => {
    vi.setSystemTime(LATER);
    h.earlier = { ...existingAutoClosed(), checkOutAt: null };
    h.openPunch = { id: "p-ot", kind: "OVERTIME", sequence: 2, checkInAt: PAST_MIDNIGHT, checkOutAt: null };
    h.request = { id: "req-1", status: "PENDING", insideMinutes: 25 };
    const { finishOvertime } = await overtimeService();
    const { status, body } = await punch({
      action: "check-out",
      latitude: INSIDE.lat,
      longitude: INSIDE.lng,
      accuracy: 10,
    });
    expect(status).toBe(200);
    expect(finishOvertime).toHaveBeenCalledWith("t-1", "req-1", LATER, "PERSON");
    expect(String(body.message)).toContain("Overtime ended");
  });

  it("phone: checking out reaches yesterday's open overtime even when today's day is closed", async () => {
    vi.setSystemTime(LATER);
    h.existing = {
      id: "rec-2",
      workDate: new Date("2026-12-06T00:00:00.000Z"),
      checkInAt: new Date("2026-12-05T18:50:00.000Z"),
      checkOutAt: new Date("2026-12-05T19:00:00.000Z"),
      policySnapshot: null,
      punches: [],
    };
    h.earlier = { ...existingAutoClosed(), checkOutAt: null };
    h.openPunch = { id: "p-ot", kind: "OVERTIME", sequence: 2, checkInAt: PAST_MIDNIGHT, checkOutAt: null };
    h.request = { id: "req-1", status: "PENDING", insideMinutes: 25 };
    const { finishOvertime } = await overtimeService();
    const { body } = await punch({ action: "check-out", latitude: INSIDE.lat, longitude: INSIDE.lng, accuracy: 10 });
    expect(finishOvertime).toHaveBeenCalledWith("t-1", "req-1", LATER, "PERSON");
    expect(String(body.message)).toContain("Overtime ended");
  });
});

/* ------------------------------------------------------------------------
 * Final review minors: the late message's day end is capped by the
 * last check-out time; auto check-out notes name the cut-off when it
 * closed the day.
 * --------------------------------------------------------------------- */

describe("the day's end and the auto check-out words (final review minors)", () => {
  const LATE_IN = new Date("2026-12-05T05:30:00.000Z"); // 11:00, an hour late on 10–19
  const CAPPED = new Date("2026-12-05T14:00:00.000Z"); // 19:30, the last check-out time
  const hoursCapped = { dayCountedBy: "HOURS", autoCheckOut: true, lastCheckOutMinutes: 19 * 60 + 30 };

  it("todayOvertime: the personal end is capped by the cut-off", () => {
    const t = todayOvertime({
      policy: readWorkPolicy(hoursCapped),
      geofenceOn: true,
      roleKey: "EMPLOYEE",
      record: { checkInAt: LATE_IN, checkOutAt: null, policySnapshot: null, punches: [{ checkInAt: LATE_IN, checkOutAt: null }] },
      request: null,
      shift: SHIFT,
      timezone: TZ,
      now: new Date("2026-12-05T06:00:00.000Z"),
    });
    expect(t.personalEndAt).toBe(CAPPED.toISOString());
  });

  it("web: a late check-in is told the capped time", async () => {
    vi.setSystemTime(LATE_IN);
    h.existing = null;
    h.policy = hoursCapped;
    const { checkInAction } = await import("@/lib/attendance/actions");
    expect(await checkInAction({ coords: INSIDE })).toMatchObject({
      ok: true,
      detail: `Late by 60 min · your day ends at ${formatClockTime(CAPPED, TZ)}.`,
    });
  });

  it("phone: the same", async () => {
    vi.setSystemTime(LATE_IN);
    h.existing = null;
    h.policy = hoursCapped;
    const { POST } = await import("@/app/api/v1/attendance/punch/route");
    const res = await POST({
      json: async () => ({ action: "check-in", latitude: INSIDE.lat, longitude: INSIDE.lng, accuracy: 10 }),
    } as unknown as Parameters<typeof POST>[0]);
    expect(String(((await res.json()) as Row).message)).toContain(
      `Late by 60 min · your day ends at ${formatClockTime(CAPPED, TZ)}.`,
    );
  });

  const byCutoff = () => ({
    ...existingAutoClosed(),
    policySnapshot: { autoCheckOut: { at: AUTO_OUT.toISOString(), afterMinutes: 0, policyVersion: 1, byCutoff: true } },
  });

  it("web: already checked out by the cut-off says so", async () => {
    h.existing = byCutoff();
    h.openPunch = null;
    const { checkOutAction } = await import("@/lib/attendance/actions");
    expect(await checkOutAction({ coords: INSIDE })).toMatchObject({
      ok: true,
      detail: "Your company checks people out automatically at the company's last check-out time.",
    });
    h.existing = existingAutoClosed();
    expect(await checkOutAction({ coords: INSIDE })).toMatchObject({
      detail: "Your company checks people out automatically at the end of the shift.",
    });
  });

  async function punch(body: Row) {
    const { POST } = await import("@/app/api/v1/attendance/punch/route");
    const res = await POST({ json: async () => body } as unknown as Parameters<typeof POST>[0]);
    return (await res.json()) as Row;
  }
  const out = { action: "check-out", latitude: INSIDE.lat, longitude: INSIDE.lng, accuracy: 10 };

  it("phone: already checked out by the cut-off says so", async () => {
    h.existing = byCutoff();
    expect((await punch(out)).message).toBe(
      `Checked out automatically at ${formatClockTime(AUTO_OUT, TZ)}, the company's last check-out time.`,
    );
    h.existing = existingAutoClosed();
    expect((await punch(out)).message).toBe(
      `Checked out automatically at ${formatClockTime(AUTO_OUT, TZ)}, the end of your shift.`,
    );
  });

  it("phone: the note about a day just closed names the cut-off", async () => {
    const { settleAutoCheckOuts } = await import("@/lib/attendance/auto-checkout");
    vi.mocked(settleAutoCheckOuts).mockResolvedValueOnce([
      { recordId: "rec-0", membershipId: "m-1", checkInAt: CHECK_IN, checkOutAt: AUTO_OUT, byCutoff: true },
    ]);
    // The next day's check-in, which found yesterday's open day and closed it.
    h.existing = null;
    vi.setSystemTime(new Date("2026-12-06T04:00:00.000Z"));
    expect(String((await punch({ ...out, action: "check-in" })).message)).toContain(
      `was checked out automatically at ${formatClockTime(AUTO_OUT, TZ)}, the company's last check-out time.`,
    );
  });
});
