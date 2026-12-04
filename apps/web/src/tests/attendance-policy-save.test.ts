/**
 * The attendance-policy writers keep every stored field (spec §6.1):
 * saving the old fields keeps overtime; saving overtime keeps radius and
 * grace; overtime needs the geofence feature, auto check-out and a last
 * check-out time (nothing is saved otherwise). The rules PUT merges the
 * same way. The per-person rates action is tenant-scoped. No database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  stored: null as Row | null,
  geofenceOn: true,
  saved: [] as Row[],
  audits: [] as Row[],
  /** Memberships that exist, by tenant. */
  memberships: [] as Array<{ id: string; tenantId: string; overtimeRatePerHour: number | null }>,
  membershipWrites: [] as Row[],
  session: { tenant: { id: "t1" }, user: { id: "u1" } } as Row,
  allowed: true,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/authz/guard", () => ({
  checkAccess: vi.fn(async () => ({ session: h.session, decision: { allowed: h.allowed, message: "No." } })),
}));
vi.mock("@/lib/auth/api-auth", () => ({
  resolveApiAuth: vi.fn(async () => ({ ok: true, session: h.session, db: dbMock() })),
  apiAuthError: vi.fn(),
}));
vi.mock("@/lib/policies", () => ({
  getPolicy: vi.fn(async (_t: string, key: string) => (key === "attendance" ? h.stored : null)),
  getPolicyVersion: vi.fn(async () => 3),
  setPolicy: vi.fn(async (_t: string, _k: string, value: Row) => {
    h.saved.push(value);
    return { version: 4, previous: h.stored };
  }),
}));
vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(async (_s: unknown, e: Row) => {
    h.audits.push(e);
  }),
}));
vi.mock("@/lib/authz/entitlements", () => ({ loadEntitlements: vi.fn(async () => ({})) }));
vi.mock("@/lib/authz/flags", () => ({ evaluateAccess: vi.fn(() => ({ allowed: h.geofenceOn })) }));

function dbMock() {
  return {
    branch: { count: async () => 0, findMany: async () => [] },
    shift: {
      findFirst: async () => null,
      findMany: async () => [],
      create: async () => ({ id: "s1", name: "General shift", startMinutes: 540, endMinutes: 1080, graceMinutes: 10 }),
      update: async () => ({ id: "s1", name: "General shift", startMinutes: 540, endMinutes: 1080, graceMinutes: 10 }),
    },
    tenantMembership: {
      findMany: async ({ where }: { where: { tenantId: string; id: { in: string[] } } }) =>
        h.memberships.filter((m) => m.tenantId === where.tenantId && where.id.in.includes(m.id)),
      updateMany: async (args: Row) => {
        h.membershipWrites.push(args);
        return { count: 1 };
      },
    },
    $transaction: async (ops: Array<Promise<unknown>>) => Promise.all(ops),
  };
}
vi.mock("@/lib/db", () => ({ getDb: () => dbMock() }));

import { saveAttendancePolicyAction } from "@/lib/policies/actions";
import { saveOvertimeRatesAction } from "@/lib/overtime/rate-actions";
import { GET, PUT } from "@/app/api/v1/attendance/rules/route";

const STORED = {
  graceMinutes: 15,
  radiusM: 400,
  requireReasonOutsideArea: false,
  autoCheckOut: true,
  autoCheckOutAfterMinutes: 20,
  autoCheckOutSince: "2026-12-01T00:00:00.000Z",
  lastCheckOutMinutes: 1260,
  dayCountedBy: "HOURS",
  overtimeEnabled: true,
  overtimeMinimumMinutes: 45,
  overtimeReminderMinutes: 20,
  overtimeRatePerHour: 150,
  outsideAlertMinutes: 25,
};

beforeEach(() => {
  h.stored = { ...STORED };
  h.geofenceOn = true;
  h.saved = [];
  h.audits = [];
  h.memberships = [];
  h.membershipWrites = [];
  h.allowed = true;
});

describe("saveAttendancePolicyAction", () => {
  it("keeps stored overtime fields when only the old fields are saved", async () => {
    const r = await saveAttendancePolicyAction({
      graceMinutes: 5,
      radiusM: 200,
      requireReasonOutsideArea: true,
      autoCheckOut: true,
      autoCheckOutAfterMinutes: 10,
    });
    expect(r.ok).toBe(true);
    expect(h.saved[0]).toMatchObject({
      graceMinutes: 5,
      radiusM: 200,
      autoCheckOutAfterMinutes: 10,
      autoCheckOutSince: "2026-12-01T00:00:00.000Z",
      lastCheckOutMinutes: 1260,
      dayCountedBy: "HOURS",
      overtimeEnabled: true,
      overtimeMinimumMinutes: 45,
      overtimeReminderMinutes: 20,
      overtimeRatePerHour: 150,
      outsideAlertMinutes: 25,
    });
  });

  it("keeps radius and grace when only overtime fields are saved", async () => {
    const r = await saveAttendancePolicyAction({ overtimeRatePerHour: 200, lastCheckOutMinutes: null, overtimeEnabled: false });
    expect(r.ok).toBe(true);
    expect(h.saved[0]).toMatchObject({
      graceMinutes: 15,
      radiusM: 400,
      requireReasonOutsideArea: false,
      autoCheckOut: true,
      overtimeRatePerHour: 200,
      lastCheckOutMinutes: null,
      overtimeEnabled: false,
    });
  });

  it("refuses turning overtime on with the geofence off, and saves nothing", async () => {
    h.geofenceOn = false;
    const r = await saveAttendancePolicyAction({ overtimeEnabled: true });
    expect(r).toEqual({
      ok: false,
      error: "Overtime needs the Permitted-area check switched on in Module Management.",
    });
    expect(h.saved).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });

  it("refuses overtime without a last check-out time", async () => {
    const r = await saveAttendancePolicyAction({ lastCheckOutMinutes: null });
    expect(r).toEqual({ ok: false, error: "Set a last check-out time to use overtime." });
    expect(h.saved).toHaveLength(0);
  });

  it("saves radius only when the geofence is off but overtime was already stored on", async () => {
    h.geofenceOn = false;
    const r = await saveAttendancePolicyAction({ radiusM: 250 });
    expect(r.ok).toBe(true);
    expect(h.saved[0]).toMatchObject({ radiusM: 250, overtimeEnabled: true });
  });

  it("explains how to switch Auto check-out off while overtime is on", async () => {
    const r = await saveAttendancePolicyAction({ autoCheckOut: false });
    expect(r).toEqual({
      ok: false,
      error:
        "To switch Auto check-out off, first turn off Overtime and clear the last check-out time in Overtime and working hours.",
    });
    expect(h.saved).toHaveLength(0);
  });

  it("refuses out-of-range overtime values", async () => {
    const r = await saveAttendancePolicyAction({ overtimeReminderMinutes: 2 });
    expect(r.ok).toBe(false);
    expect(h.saved).toHaveLength(0);
  });
});

describe("PUT /api/v1/attendance/rules", () => {
  const put = (body: Row) =>
    PUT(new NextRequest("http://x/api/v1/attendance/rules", { method: "PUT", body: JSON.stringify(body) }));

  it("merges: saving shift and grace keeps overtime fields and the radius", async () => {
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", gracePeriodMinutes: 5 });
    expect(res.status).toBe(200);
    expect(h.saved[0]).toMatchObject({
      graceMinutes: 5,
      radiusM: 400,
      lastCheckOutMinutes: 1260,
      overtimeEnabled: true,
      overtimeRatePerHour: 150,
      outsideAlertMinutes: 25,
      autoCheckOutSince: "2026-12-01T00:00:00.000Z",
    });
  });

  it("saves unrelated fields when the geofence is off but overtime was stored on", async () => {
    h.geofenceOn = false;
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", geofenceRadiusMeters: 250 });
    expect(res.status).toBe(200);
    expect(h.saved[0]).toMatchObject({ radiusM: 250, overtimeEnabled: true });
  });

  it("gives the Auto check-out off message while overtime is on", async () => {
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", autoCheckOut: false });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/^To switch Auto check-out off/);
    expect(h.saved).toHaveLength(0);
  });

  it("refuses turning overtime on with the geofence off before saving anything", async () => {
    h.geofenceOn = false;
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", overtimeEnabled: true });
    expect(res.status).toBe(400);
    expect(h.saved).toHaveLength(0);
  });
});

describe("GET /api/v1/attendance/rules", () => {
  const get = () => GET(new NextRequest("http://x/api/v1/attendance/rules"));

  it.each([true, false])("tells the phone whether the Permitted-area check is on (%s)", async (on) => {
    h.geofenceOn = on;
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.geofenceOn).toBe(on);
    expect(body.data.overtimeEnabled).toBe(true);
  });
});

describe("saveOvertimeRatesAction", () => {
  beforeEach(() => {
    h.memberships = [
      { id: "m1", tenantId: "t1", overtimeRatePerHour: null },
      { id: "other", tenantId: "t2", overtimeRatePerHour: null },
    ];
  });

  it("saves a rate and clears one, audited", async () => {
    h.memberships.push({ id: "m2", tenantId: "t1", overtimeRatePerHour: 90 });
    const r = await saveOvertimeRatesAction({
      rates: [
        { membershipId: "m1", ratePerHour: 120.5 },
        { membershipId: "m2", ratePerHour: null },
      ],
    });
    expect(r.ok).toBe(true);
    expect(h.membershipWrites).toEqual([
      { where: { id: "m1", tenantId: "t1" }, data: { overtimeRatePerHour: 120.5 } },
      { where: { id: "m2", tenantId: "t1" }, data: { overtimeRatePerHour: null } },
    ]);
    expect(h.audits[0]).toMatchObject({ action: "policy.overtime_rates_changed" });
  });

  it("rejects a negative rate", async () => {
    const r = await saveOvertimeRatesAction({ rates: [{ membershipId: "m1", ratePerHour: -1 }] });
    expect(r.ok).toBe(false);
    expect(h.membershipWrites).toHaveLength(0);
  });

  it("refuses a person from another company and saves nothing", async () => {
    const r = await saveOvertimeRatesAction({
      rates: [
        { membershipId: "m1", ratePerHour: 100 },
        { membershipId: "other", ratePerHour: 100 },
      ],
    });
    expect(r.ok).toBe(false);
    expect(h.membershipWrites).toHaveLength(0);
  });

  it("accepts at most 500 rows", async () => {
    const rates = Array.from({ length: 501 }, (_, i) => ({ membershipId: `m${i}`, ratePerHour: 1 }));
    expect((await saveOvertimeRatesAction({ rates })).ok).toBe(false);
  });

  it("needs policy.edit", async () => {
    h.allowed = false;
    const r = await saveOvertimeRatesAction({ rates: [{ membershipId: "m1", ratePerHour: 1 }] });
    expect(r.ok).toBe(false);
    expect(h.membershipWrites).toHaveLength(0);
  });
});
