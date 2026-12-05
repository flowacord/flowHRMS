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
  /** How often the people were looked up (a non-id must never reach the database). */
  membershipLookups: 0,
  session: { tenant: { id: "t1" }, user: { id: "u1" } } as Row,
  allowed: true,
  /** The company's shifts, as the last check-out check reads them. */
  shifts: [] as Array<{ name: string; startMinutes: number; endMinutes: number; isDefault: boolean }>,
  /** Overtime visits open in the company. */
  openOvertime: 0,
  punchCounts: [] as Row[],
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
      findMany: async () => h.shifts,
      create: async () => ({ id: "s1", name: "General shift", startMinutes: 540, endMinutes: 1080, graceMinutes: 10 }),
      update: async () => ({ id: "s1", name: "General shift", startMinutes: 540, endMinutes: 1080, graceMinutes: 10 }),
    },
    attendancePunch: {
      count: async (args: Row) => {
        h.punchCounts.push(args);
        return h.openOvertime;
      },
    },
    tenantMembership: {
      findMany: async ({ where }: { where: { tenantId: string; id: { in: string[] } } }) => {
        h.membershipLookups += 1;
        return h.memberships.filter((m) => m.tenantId === where.tenantId && where.id.in.includes(m.id));
      },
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
  h.membershipLookups = 0;
  h.allowed = true;
  h.shifts = [];
  h.openOvertime = 0;
  h.punchCounts = [];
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
    h.stored = { ...STORED, overtimeEnabled: false };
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

  it("refuses a last check-out time inside one of the company's shifts (I2)", async () => {
    h.shifts = [
      { name: "Day", startMinutes: 600, endMinutes: 1140, isDefault: true },
      { name: "Night", startMinutes: 1320, endMinutes: 360, isDefault: false },
    ];
    const r = await saveAttendancePolicyAction({ lastCheckOutMinutes: 23 * 60 });
    expect(r).toEqual({
      ok: false,
      error: "The last check-out time falls inside the Night shift (22:00–06:00). Pick a time outside every shift.",
    });
    expect(h.saved).toHaveLength(0);
    expect((await saveAttendancePolicyAction({ lastCheckOutMinutes: 21 * 60 })).ok).toBe(true);
  });

  it("doesn't re-check the stored time when it is resent unchanged (I2)", async () => {
    // Stored 21:00, a shift added later covers it: other saves still go through.
    h.shifts = [{ name: "Late", startMinutes: 1200, endMinutes: 1380, isDefault: false }];
    expect((await saveAttendancePolicyAction({ lastCheckOutMinutes: 1260, overtimeMinimumMinutes: 15 })).ok).toBe(true);
  });

  it("checks the built-in shift when the company has none (I2)", async () => {
    const r = await saveAttendancePolicyAction({ lastCheckOutMinutes: 12 * 60 });
    expect(r).toEqual({
      ok: false,
      error: "The last check-out time falls inside the General shift (09:30–18:30). Pick a time outside every shift.",
    });
  });

  it("refuses switching overtime off while someone's overtime is open, and saves nothing (I5)", async () => {
    h.openOvertime = 1;
    const r = await saveAttendancePolicyAction({ overtimeEnabled: false, lastCheckOutMinutes: null });
    expect(r).toEqual({ ok: false, error: "Someone is working overtime right now. Try again after it ends." });
    expect(h.saved).toHaveLength(0);
    expect(h.punchCounts[0]).toMatchObject({
      where: { tenantId: "t1", kind: "OVERTIME", checkOutAt: null },
    });
    // Other saves go through, and aren't asked about it.
    h.punchCounts = [];
    expect((await saveAttendancePolicyAction({ overtimeMinimumMinutes: 30 })).ok).toBe(true);
    expect(h.punchCounts).toHaveLength(0);
  });

  it("lets the card re-save with overtime stored on while the geofence is off (I6)", async () => {
    h.geofenceOn = false;
    const r = await saveAttendancePolicyAction({ overtimeEnabled: true, overtimeMinimumMinutes: 30 });
    expect(r.ok).toBe(true);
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
    h.stored = { ...STORED, overtimeEnabled: false };
    h.geofenceOn = false;
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", overtimeEnabled: true });
    expect(res.status).toBe(400);
    expect(h.saved).toHaveLength(0);
  });

  it("lets the phone re-save with overtime stored on while the geofence is off (I6)", async () => {
    h.geofenceOn = false;
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", overtimeEnabled: true });
    expect(res.status).toBe(200);
  });

  it("refuses a last check-out time inside the shift being saved (I2)", async () => {
    const res = await put({ shiftStart: "10:00 PM", shiftEnd: "06:00 AM", lastCheckOutMinutes: 23 * 60 });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "The last check-out time falls inside the General shift (22:00–06:00). Pick a time outside every shift.",
    );
    expect(h.saved).toHaveLength(0);
  });

  it("reads the default shift's new times, not the stored ones (I2)", async () => {
    h.shifts = [{ name: "Old", startMinutes: 600, endMinutes: 1200, isDefault: true }];
    // 19:00 was inside the stored 10:00–20:00; the new 09:00–18:00 leaves it out.
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", lastCheckOutMinutes: 19 * 60 });
    expect(res.status).toBe(200);
  });

  it("refuses switching Auto check-out off while someone's overtime is open (I5)", async () => {
    h.openOvertime = 2;
    const res = await put({ shiftStart: "09:00 AM", shiftEnd: "06:00 PM", autoCheckOut: false });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Someone is working overtime right now. Try again after it ends.");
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
      { id: "11111111-1111-4111-8111-111111111111", tenantId: "t1", overtimeRatePerHour: null },
      { id: "33333333-3333-4333-8333-333333333333", tenantId: "t2", overtimeRatePerHour: null },
    ];
  });

  it("saves a rate and clears one, audited", async () => {
    h.memberships.push({ id: "22222222-2222-4222-8222-222222222222", tenantId: "t1", overtimeRatePerHour: 90 });
    const r = await saveOvertimeRatesAction({
      rates: [
        { membershipId: "11111111-1111-4111-8111-111111111111", ratePerHour: 120.5 },
        { membershipId: "22222222-2222-4222-8222-222222222222", ratePerHour: null },
      ],
    });
    expect(r.ok).toBe(true);
    expect(h.membershipWrites).toEqual([
      { where: { id: "11111111-1111-4111-8111-111111111111", tenantId: "t1" }, data: { overtimeRatePerHour: 120.5 } },
      { where: { id: "22222222-2222-4222-8222-222222222222", tenantId: "t1" }, data: { overtimeRatePerHour: null } },
    ]);
    expect(h.audits[0]).toMatchObject({ action: "policy.overtime_rates_changed" });
  });

  it("rejects a negative rate", async () => {
    const r = await saveOvertimeRatesAction({ rates: [{ membershipId: "11111111-1111-4111-8111-111111111111", ratePerHour: -1 }] });
    expect(r.ok).toBe(false);
    expect(h.membershipWrites).toHaveLength(0);
  });

  it("refuses a person from another company and saves nothing", async () => {
    const r = await saveOvertimeRatesAction({
      rates: [
        { membershipId: "11111111-1111-4111-8111-111111111111", ratePerHour: 100 },
        { membershipId: "33333333-3333-4333-8333-333333333333", ratePerHour: 100 },
      ],
    });
    expect(r.ok).toBe(false);
    expect(h.membershipWrites).toHaveLength(0);
  });

  it("accepts at most 500 rows", async () => {
    const rates = Array.from({ length: 501 }, (_, i) => ({ membershipId: `m${i}`, ratePerHour: 1 }));
    expect((await saveOvertimeRatesAction({ rates })).ok).toBe(false);
  });

  it("refuses something that isn't a person's id as not in the company, saving nothing (minor)", async () => {
    const r = await saveOvertimeRatesAction({ rates: [{ membershipId: "not-an-id", ratePerHour: 100 }] });
    expect(r).toEqual({ ok: false, error: "One of these people isn't in your company." });
    expect(h.membershipWrites).toHaveLength(0);
    // Refused before the lookup: Postgres rejects a non-uuid id outright (a 500).
    expect(h.membershipLookups).toBe(0);
  });

  it("the phone's PUT answers 400 for it, not 500 (minor)", async () => {
    const { PUT: putRates } = await import("@/app/api/v1/overtime/rates/route");
    const res = await putRates(
      new NextRequest("http://x/api/v1/overtime/rates", {
        method: "PUT",
        body: JSON.stringify({ rates: [{ membershipId: "m1", ratePerHour: 100 }] }),
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("One of these people isn't in your company.");
    expect(h.membershipLookups).toBe(0);
  });

  it("needs policy.edit", async () => {
    h.allowed = false;
    const r = await saveOvertimeRatesAction({ rates: [{ membershipId: "11111111-1111-4111-8111-111111111111", ratePerHour: 1 }] });
    expect(r.ok).toBe(false);
    expect(h.membershipWrites).toHaveLength(0);
  });
});
