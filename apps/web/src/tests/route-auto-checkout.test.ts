/**
 * Route tracking stops at the company's automatic check-out — without
 * anyone opening the attendance screen (D3, PLAY-LOCATION-DECLARATIONS.md).
 *
 * routeStanding is what the phone's every upload and status check asks.
 * It now settles the person's auto check-out first: once the shift (plus
 * the company's delay) has ended, the day is closed and the phone is told
 * to stop. If settling fails, the answer is still given (and logged).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  /** The open punch, until auto check-out closes it. */
  open: true,
  settleCalls: [] as Array<{ tenantId: string; membershipId?: string; timezone: string }>,
  settleThrows: false,
  /** Field visits and the location check on in Module Management. */
  companyOn: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn(), recordSystemAuditEvent: vi.fn() }));
vi.mock("@/lib/attendance/auto-checkout", () => ({
  settleAutoCheckOuts: vi.fn(async (input: { tenantId: string; membershipId?: string; timezone: string }) => {
    state.settleCalls.push(input);
    if (state.settleThrows) throw new Error("policy read failed");
    state.open = false; // the shift ended: the day is closed at its end
    return [];
  }),
}));
vi.mock("@/lib/field-visits/service", () => ({ fieldVisitsReady: vi.fn() }));
vi.mock("@/lib/route/switch", () => ({
  routeTrackingOn: vi.fn(async () => state.companyOn),
  trackedRole: (roleKey: string) => roleKey !== "OWNER",
}));
vi.mock("@/lib/consent/record", () => ({
  consentStandings: vi.fn(async () => [
    { key: "employee", status: { state: "current", choices: [{ key: "work_route", granted: true }] } },
  ]),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    // Not read for enrolment any more: everyone but owners (switch.ts).
    tenantMembership: { findUnique: vi.fn(async () => ({ routeTracking: false })) },
    // The after-hours watch looks for the latest day; none here (route-watch.test.ts).
    attendanceRecord: { findFirst: vi.fn(async () => null) },
    attendancePunch: {
      findFirst: vi.fn(async () =>
        state.open ? { recordId: "rec-1", checkInAt: new Date("2026-11-05T03:30:00Z") } : null,
      ),
    },
  }),
}));

import { routeStanding } from "@/lib/route/service";

const session = {
  source: "supabase",
  user: { id: "user-1" },
  tenant: { id: "tenant-1", timezone: "Asia/Kolkata" },
  membership: { id: "member-1", roleKey: "EMPLOYEE" },
} as never;

beforeEach(() => {
  state.open = true;
  state.settleCalls = [];
  state.settleThrows = false;
  state.companyOn = true;
});

describe("who is tracked (owner, 3 Dec 2026)", () => {
  const at = new Date("2026-11-05T06:00:00Z");
  it("an employee is tracked whenever the company has it on, with no per-person switch", async () => {
    state.settleThrows = true; // keep the day open
    const standing = await routeStanding(session, at);
    expect(standing.companyOn).toBe(true);
    expect(standing.enrolled).toBe(true);
    expect(standing.stopReason).toBeNull();
  });

  it("an owner is never tracked", async () => {
    state.settleThrows = true;
    const owner = { ...(session as object), membership: { id: "member-1", roleKey: "OWNER" } } as never;
    const standing = await routeStanding(owner, at);
    expect(standing.enrolled).toBe(false);
    expect(standing.stopReason).toBe("not_enrolled");
  });

  it("nobody is tracked when Field visits or the location check is off", async () => {
    state.settleThrows = true;
    state.companyOn = false;
    const standing = await routeStanding(session, at);
    expect(standing.enrolled).toBe(false);
    expect(standing.stopReason).toBe("company_off");
  });
});

describe("routeStanding and automatic check-out", () => {
  it("settles this person's auto check-out first, then says stop: checked out", async () => {
    const standing = await routeStanding(session, new Date("2026-11-05T13:00:00Z"));
    expect(state.settleCalls).toEqual([
      expect.objectContaining({ tenantId: "tenant-1", membershipId: "member-1", timezone: "Asia/Kolkata" }),
    ]);
    expect(standing.day).toBeNull();
    expect(standing.stopReason).toBe("checked_out");
  });

  it("if settling fails, still answers (from the punch as it stands)", async () => {
    state.settleThrows = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const standing = await routeStanding(session, new Date("2026-11-05T13:00:00Z"));
    expect(standing.stopReason).toBeNull();
    expect(standing.day).not.toBeNull();
  });
});
