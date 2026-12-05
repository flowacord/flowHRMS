/**
 * GET /api/v1/attendance/today — the phone's attendance tab. Sign-in, the
 * database and the services are stood in; proven here: the team roster's
 * overtime fields (spec 2026-12-05-overtime §6.11, §6.12) and the day
 * status on the recent days list (§6.10).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => {
  const db = {
    branch: { count: vi.fn() },
    shift: { findFirst: vi.fn() },
    attendanceRecord: { findFirst: vi.fn(), findMany: vi.fn() },
    tenantMembership: { findMany: vi.fn() },
    overtimeRequest: { groupBy: vi.fn() },
  };
  return {
    db,
    permissions: new Set<string>(["attendance.view"]),
    visible: null as string[] | null,
    policy: {} as Record<string, unknown>,
    earlier: null as { id: string } | null,
  };
});

vi.mock("@/lib/auth/api-auth", () => ({
  resolveApiAuth: vi.fn(async () => ({
    ok: true,
    db: h.db,
    membership: { id: "m1", branch: null, shift: null, canCheckInAtAnyBranch: false },
    session: {
      tenant: { id: "t1", timezone: "Asia/Kolkata" },
      user: { id: "u1" },
      membership: { id: "m1", roleKey: "MANAGER" },
      permissions: h.permissions,
    },
  })),
  apiAuthError: vi.fn(() => new Response(JSON.stringify({ ok: false }), { status: 401 })),
}));
vi.mock("@/lib/authz/entitlements", () => ({ loadEntitlements: vi.fn(async () => ({})) }));
vi.mock("@/lib/authz/flags", () => ({ evaluateAccess: vi.fn(() => ({ allowed: true })) }));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: vi.fn(async () => "all") }));
vi.mock("@/lib/authz/scope", () => ({ visibleIds: vi.fn(() => h.visible) }));
vi.mock("@/lib/attendance/auto-checkout", () => ({ settleAutoCheckOuts: vi.fn(async () => undefined) }));
vi.mock("@/lib/attendance/service", () => ({ loadAttendancePolicyMeta: vi.fn(async () => ({ radiusM: 100 })) }));
vi.mock("@/lib/overtime/punch", () => ({ loadTodayOvertime: vi.fn(async () => ({ enabled: true })) }));
vi.mock("@/lib/overtime/earlier-day", () => ({ earlierOvertimeDay: vi.fn(async () => h.earlier) }));
vi.mock("@/lib/overtime/service", () => ({ loadWorkPolicy: vi.fn(async () => h.policy) }));

import { GET } from "@/app/api/v1/attendance/today/route";
import { WORK_POLICY_DEFAULTS } from "@/lib/overtime/policy";
import { loadTodayOvertime } from "@/lib/overtime/punch";
import { earlierOvertimeDay } from "@/lib/overtime/earlier-day";

const member = (id: string, name: string) => ({
  id,
  status: "ACTIVE",
  employeeCode: id.toUpperCase(),
  canCheckInAtAnyBranch: false,
  branch: null,
  role: { name: "Employee", key: "EMPLOYEE" },
  user: { displayName: name, email: null, phone: null },
});

const day = (membershipId: string, summary: unknown) => ({
  id: `r-${membershipId}`,
  membershipId,
  checkInAt: new Date("2026-12-05T03:30:00.000Z"),
  checkOutAt: null,
  lateMinutes: 0,
  reviewStatus: "NONE",
  policySnapshot: null,
  routeDay: summary === undefined ? null : { summary },
});

async function roster() {
  const res = await GET(new NextRequest("http://localhost/api/v1/attendance/today"));
  expect(res.status).toBe(200);
  const body = await res.json();
  return body.data.teamRoster as Array<{ id: string; outsideAreaMinutes: number | null; overtimePending: number }>;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.permissions = new Set(["attendance.view"]);
  h.visible = null;
  h.policy = { ...WORK_POLICY_DEFAULTS, outsideAlertMinutes: 30 };
  h.earlier = null;
  h.db.branch.count.mockResolvedValue(0);
  h.db.shift.findFirst.mockResolvedValue(null);
  h.db.attendanceRecord.findFirst.mockResolvedValue(null);
  h.db.tenantMembership.findMany.mockResolvedValue([member("m2", "Asha Rao"), member("m3", "Ravi Kumar")]);
  // First call: the caller's recent days; second: the team's today.
  h.db.attendanceRecord.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  h.db.overtimeRequest.groupBy.mockResolvedValue([]);
});

describe("GET /api/v1/attendance/today — team roster", () => {
  it("gives the outside-area minutes only when they go over the company's limit", async () => {
    h.db.attendanceRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([day("m2", { outsideAreaMinutes: 65 }), day("m3", { outsideAreaMinutes: 30 })]);
    const rows = await roster();
    expect(rows.find((r) => r.id === "m2")?.outsideAreaMinutes).toBe(65);
    // At the limit is not over it.
    expect(rows.find((r) => r.id === "m3")?.outsideAreaMinutes).toBeNull();
  });

  it("gives none when the limit is 0 (off), the minutes are missing, or there is no day", async () => {
    h.policy = { ...WORK_POLICY_DEFAULTS, outsideAlertMinutes: 0 };
    h.db.attendanceRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([day("m2", { outsideAreaMinutes: 300 })]);
    expect((await roster()).every((r) => r.outsideAreaMinutes === null)).toBe(true);

    h.policy = { ...WORK_POLICY_DEFAULTS, outsideAlertMinutes: 30 };
    h.db.attendanceRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([day("m2", { v: 1 }), day("m3", undefined)]);
    expect((await roster()).every((r) => r.outsideAreaMinutes === null)).toBe(true);
  });

  it("reads the route summary with the team's day records", async () => {
    await roster();
    const teamQuery = h.db.attendanceRecord.findMany.mock.calls[1][0];
    expect(teamQuery.include).toEqual({ routeDay: { select: { summary: true } } });
  });

  it("counts each person's pending overtime, for the people the roster shows", async () => {
    h.visible = ["m2", "m3"];
    h.db.overtimeRequest.groupBy.mockResolvedValue([{ membershipId: "m2", _count: { _all: 2 } }]);
    const rows = await roster();
    expect(rows.find((r) => r.id === "m2")?.overtimePending).toBe(2);
    expect(rows.find((r) => r.id === "m3")?.overtimePending).toBe(0);
    expect(h.db.overtimeRequest.groupBy).toHaveBeenCalledWith({
      by: ["membershipId"],
      where: { tenantId: "t1", status: "PENDING", membershipId: { in: ["m2", "m3"] } },
      _count: { _all: true },
    });
  });

  it("asks nothing about the team for someone who can't see it", async () => {
    h.permissions = new Set();
    const res = await GET(new NextRequest("http://localhost/api/v1/attendance/today"));
    const body = await res.json();
    expect(body.data.teamRoster).toBeUndefined();
    expect(h.db.overtimeRequest.groupBy).not.toHaveBeenCalled();
  });

  it("reads the attendance settings once and hands them to today's overtime", async () => {
    await roster();
    expect(vi.mocked(loadTodayOvertime).mock.calls[0][0].policy).toBe(h.policy);
    // The Permitted-area check goes with it: overtime is off without it (I6).
    expect(vi.mocked(loadTodayOvertime).mock.calls[0][0].geofenceOn).toBe(true);
  });

  it("shows yesterday's day after midnight while it still owns its overtime (I1)", async () => {
    const yesterday = {
      id: "rec-y",
      membershipId: "m1",
      workDate: new Date("2026-12-05T00:00:00.000Z"),
      checkInAt: new Date("2026-12-05T04:30:00.000Z"),
      checkOutAt: new Date("2026-12-05T13:30:00.000Z"),
      lateMinutes: 0,
      reviewStatus: "NONE",
      checkInOutcome: "INSIDE",
      policySnapshot: { autoCheckOut: { at: "2026-12-05T13:30:00.000Z", afterMinutes: 0, policyVersion: 1 } },
      branch: null,
      punches: [],
    };
    h.earlier = { id: "rec-y" };
    h.db.attendanceRecord.findFirst.mockImplementation(async (args: { where: { id?: string } }) =>
      args.where.id === "rec-y" ? yesterday : null,
    );
    await roster();
    expect(vi.mocked(earlierOvertimeDay).mock.calls[0][0]).toMatchObject({ today: null, geofenceOn: true, policy: h.policy });
    expect(vi.mocked(loadTodayOvertime).mock.calls[0][0].record?.id).toBe("rec-y");
  });
});

describe("GET /api/v1/attendance/today — recent days", () => {
  const closed = (id: string, outAt: string) => ({
    id,
    membershipId: "m1",
    workDate: new Date("2026-12-04T00:00:00.000Z"),
    checkInAt: new Date("2026-12-04T03:30:00.000Z"),
    checkOutAt: new Date(outAt),
    lateMinutes: 0,
    reviewStatus: "NONE",
    checkInOutcome: "INSIDE",
    policySnapshot: { shift: { startMinutes: 540, endMinutes: 1080 } },
    branch: null,
    punches: [],
  });

  it("marks a finished day Full or Short when days are counted by hours", async () => {
    h.policy = { ...WORK_POLICY_DEFAULTS, dayCountedBy: "HOURS" };
    h.db.attendanceRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([
        closed("full", "2026-12-04T12:30:00.000Z"), // 9h of a 9h shift
        closed("short", "2026-12-04T10:30:00.000Z"),
        { ...closed("open", "2026-12-04T10:30:00.000Z"), checkOutAt: null },
      ])
      .mockResolvedValueOnce([]);
    const res = await GET(new NextRequest("http://localhost/api/v1/attendance/today"));
    const history = (await res.json()).data.history as Array<{ id: string; dayStatus: string | null }>;
    expect(history.map((d) => [d.id, d.dayStatus])).toEqual([
      ["full", "FULL"],
      ["short", "SHORT"],
      ["open", null],
    ]);
  });

  it("adds the made-up late note to a late day that reached Full, hours mode only", async () => {
    h.policy = { ...WORK_POLICY_DEFAULTS, dayCountedBy: "HOURS" };
    h.db.attendanceRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([
        { ...closed("late-full", "2026-12-04T12:30:00.000Z"), lateMinutes: 30 },
        { ...closed("late-short", "2026-12-04T10:30:00.000Z"), lateMinutes: 30 },
        closed("on-time", "2026-12-04T12:30:00.000Z"),
      ])
      .mockResolvedValueOnce([]);
    const res = await GET(new NextRequest("http://localhost/api/v1/attendance/today"));
    const history = (await res.json()).data.history as Array<{ id: string; lateNote: string | null }>;
    expect(history.map((d) => [d.id, d.lateNote])).toEqual([
      ["late-full", "Late by 30 min — made up by working longer."],
      ["late-short", null],
      ["on-time", null],
    ]);
  });

  it("gives no day status when days follow the shift", async () => {
    h.db.attendanceRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([closed("d1", "2026-12-04T10:30:00.000Z")])
      .mockResolvedValueOnce([]);
    const res = await GET(new NextRequest("http://localhost/api/v1/attendance/today"));
    expect((await res.json()).data.history[0].dayStatus).toBeNull();
  });
});
