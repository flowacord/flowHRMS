/**
 * Automatic route tracking (owner, 3 Dec 2026).
 *
 * - Route tracking is on whenever the company has Field visits AND its
 *   location check (Attendance → Permitted-area check) on. No switch in the
 *   rules, no per-person choice.
 * - Field visits work from the moment the module is on: the default rules
 *   (version 0) are in force until the company publishes its own.
 * - Route sharing is a required part of the employee notice, so it can't be
 *   switched off on its own (older app builds still offer it).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  entitlements: {
    modules: { ATTENDANCE: true, FIELD_VISITS: true } as Record<string, boolean>,
    features: {} as Record<string, { enabled: boolean }>,
    userExceptions: {} as Record<string, boolean>,
  },
  stored: null as unknown,
  storedVersion: 3,
  recorded: [] as unknown[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authz/entitlements", () => ({ loadEntitlements: vi.fn(async () => state.entitlements) }));
vi.mock("@/lib/policies", () => ({
  getPolicy: vi.fn(async () => state.stored),
  getPolicyVersion: vi.fn(async () => state.storedVersion),
}));
vi.mock("@/lib/consent/record", () => ({
  consentStandings: vi.fn(async () => [
    {
      key: "employee",
      status: {
        state: "current",
        choices: [
          { key: "work_records", label: "", required: true, granted: true },
          { key: "work_route", label: "", required: true, granted: true },
        ],
      },
    },
  ]),
  recordConsents: vi.fn(async (entries: unknown[]) => {
    state.recorded.push(...entries);
    return [];
  }),
  requestMeta: vi.fn(async () => ({ ipAddress: null, userAgent: null })),
}));

import { routeTrackingOn, trackedRole } from "@/lib/route/switch";
import { DEFAULT_RULES_VERSION, loadFieldVisitsPolicy } from "@/lib/field-visits/access";
import { DEFAULT_FIELD_VISITS_POLICY } from "@/lib/field-visits/policy";
import { setWorkRouteConsent } from "@/lib/route/consent";

const session = (roleKey = "EMPLOYEE") =>
  ({
    source: "supabase",
    user: { id: "user-1", email: "e@example.com" },
    tenant: { id: "tenant-1", name: "Sample", timezone: "Asia/Kolkata" },
    membership: { id: "member-1", roleKey },
    permissions: new Set<string>(),
  }) as never;

beforeEach(() => {
  state.entitlements = { modules: { ATTENDANCE: true, FIELD_VISITS: true }, features: {}, userExceptions: {} };
  state.stored = null;
  state.storedVersion = 3;
  state.recorded = [];
});

describe("route tracking follows Module Management", () => {
  it("is on with Field visits on and the location check at its default (on)", async () => {
    expect(await routeTrackingOn(session())).toBe(true);
  });

  it("is off when the company turns its location check off", async () => {
    state.entitlements.features["ATTENDANCE.geofence"] = { enabled: false };
    expect(await routeTrackingOn(session())).toBe(false);
  });

  it("is off when Field visits is off", async () => {
    state.entitlements.modules = { ATTENDANCE: true };
    expect(await routeTrackingOn(session())).toBe(false);
  });

  it("is on with Field visits off when Overtime is on (overtime spec §6.8)", async () => {
    state.entitlements.modules = { ATTENDANCE: true };
    state.stored = { autoCheckOut: true, lastCheckOutMinutes: 22 * 60, overtimeEnabled: true };
    expect(await routeTrackingOn(session())).toBe(true);
  });

  it("is off with Overtime on when the location check is off", async () => {
    state.entitlements.modules = { ATTENDANCE: true };
    state.entitlements.features["ATTENDANCE.geofence"] = { enabled: false };
    state.stored = { autoCheckOut: true, lastCheckOutMinutes: 22 * 60, overtimeEnabled: true };
    expect(await routeTrackingOn(session())).toBe(false);
  });

  it("tracks everyone but owners", () => {
    expect(trackedRole("EMPLOYEE")).toBe(true);
    expect(trackedRole("MANAGER")).toBe(true);
    expect(trackedRole("ADMIN")).toBe(true);
    expect(trackedRole("OWNER")).toBe(false);
  });
});

describe("field visit rules without a Publish step", () => {
  it("the default rules are in force, as version 0, until the company publishes", async () => {
    const rules = await loadFieldVisitsPolicy("tenant-1");
    expect(rules).toEqual({ policy: DEFAULT_FIELD_VISITS_POLICY, version: DEFAULT_RULES_VERSION });
    expect(DEFAULT_RULES_VERSION).toBe(0);
    // Everyone but owners records visits under the default rules.
    expect(rules?.policy.recorders.mode).toBe("ALL");
  });

  it("a company's published rules win", async () => {
    state.stored = { ...DEFAULT_FIELD_VISITS_POLICY, farFlagMeters: 500 };
    const rules = await loadFieldVisitsPolicy("tenant-1");
    expect(rules?.version).toBe(3);
    expect(rules?.policy.farFlagMeters).toBe(500);
  });
});

describe("route sharing can't be switched off on its own", () => {
  it("refuses Stop sharing from an older app build, and records nothing", async () => {
    const result = await setWorkRouteConsent(session(), false, "toggle:work-route/mobile");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/part of your employee notice/);
    expect(state.recorded).toHaveLength(0);
  });

  it("still records someone agreeing", async () => {
    const result = await setWorkRouteConsent(session(), true, "toggle:work-route/mobile");
    expect(result.ok).toBe(true);
    expect(state.recorded).toHaveLength(1);
  });
});
