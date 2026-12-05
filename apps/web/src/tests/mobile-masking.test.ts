/**
 * Every API that returns a person's mobile gives the masked form only
 * ("+91 XXXXXXXX45", or "Not set"), and the account PUT no longer touches
 * the number (the database locks it).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const FULL = "+919829011223";
const MASK_OR_NOT_SET = /^\+91 X{8}\d{2}$|^Not set$/;

const h = vi.hoisted(() => {
  const db = {
    role: { findMany: vi.fn(async () => []) },
    tenantMembership: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    attendanceRecord: { findMany: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    auditEvent: { findFirst: vi.fn() },
    mobileChangeRequest: { findFirst: vi.fn() },
    branch: { count: vi.fn(), findFirst: vi.fn() },
    shift: { findFirst: vi.fn() },
    overtimeRequest: { groupBy: vi.fn() },
  };
  return { db, permissions: new Set<string>(["employees.view", "attendance.view"]) };
});

vi.mock("@/lib/auth/api-auth", () => ({
  resolveApiAuth: vi.fn(async () => ({
    ok: true,
    db: h.db,
    user: { id: "u1" },
    membership: { id: "m1", branch: null, shift: null, canCheckInAtAnyBranch: false },
    session: {
      tenant: { id: "t1", timezone: "Asia/Kolkata" },
      user: { id: "u1", displayName: "Me" },
      membership: { id: "m1", roleKey: "MANAGER" },
      permissions: h.permissions,
    },
  })),
  apiAuthError: vi.fn(() => new Response(JSON.stringify({ ok: false }), { status: 401 })),
}));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: vi.fn(async () => "all") }));
vi.mock("@/lib/authz/scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/authz/scope")>()),
  visibleIds: vi.fn(() => null),
}));
vi.mock("@/lib/authz/entitlements", () => ({ loadEntitlements: vi.fn(async () => ({})) }));
vi.mock("@/lib/authz/flags", () => ({ evaluateAccess: vi.fn(() => ({ allowed: true })) }));
vi.mock("@/lib/attendance/auto-checkout", () => ({ settleAutoCheckOuts: vi.fn(async () => undefined) }));
vi.mock("@/lib/attendance/service", () => ({ loadAttendancePolicyMeta: vi.fn(async () => ({ radiusM: 100 })) }));
vi.mock("@/lib/overtime/punch", () => ({ loadTodayOvertime: vi.fn(async () => ({ enabled: true })) }));
vi.mock("@/lib/overtime/earlier-day", () => ({ earlierOvertimeDay: vi.fn(async () => null) }));
vi.mock("@/lib/overtime/service", () => ({ loadWorkPolicy: vi.fn(async () => ({})) }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications", () => ({ notify: {} }));
vi.mock("@/lib/media/urls", () => ({
  mediaUrl: vi.fn(async () => null),
  mediaExists: vi.fn(async () => true),
  removeMedia: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdmin: vi.fn(() => null), ADMIN_KEY_MISSING: "x" }));
vi.mock("@/lib/email/send", () => ({ emailConfigured: vi.fn(() => false), sendMail: vi.fn() }));

import { GET as employeesGET } from "@/app/api/v1/employees/route";
import { GET as accountGET, PUT as accountPUT } from "@/app/api/v1/account/route";
import { GET as todayGET } from "@/app/api/v1/attendance/today/route";

const member = (id: string, phone: string | null) => ({
  id,
  status: "ACTIVE",
  employeeCode: id.toUpperCase(),
  canCheckInAtAnyBranch: false,
  designation: null,
  branch: null,
  role: { name: "Employee", key: "EMPLOYEE" },
  department: null,
  designationRef: null,
  user: { displayName: "Asha Rao", email: "asha@example.com", phone },
});

beforeEach(() => {
  vi.clearAllMocks();
  h.permissions = new Set(["employees.view", "attendance.view"]);
  h.db.attendanceRecord.findMany.mockResolvedValue([]);
  h.db.attendanceRecord.findFirst.mockResolvedValue(null);
  h.db.branch.count.mockResolvedValue(0);
  h.db.branch.findFirst.mockResolvedValue(null);
  h.db.shift.findFirst.mockResolvedValue(null);
  h.db.overtimeRequest.groupBy.mockResolvedValue([]);
  h.db.auditEvent.findFirst.mockResolvedValue(null);
  h.db.mobileChangeRequest.findFirst.mockResolvedValue(null);
});

describe("employees GET", () => {
  it("never returns a full number", async () => {
    h.db.tenantMembership.findMany.mockResolvedValue([member("m2", FULL), member("m3", "+919876543210")]);
    const res = await employeesGET(new NextRequest("http://localhost/api/v1/employees"));
    const body = await res.json();
    expect(body.data).toHaveLength(2);
    for (const e of body.data) expect(e.phone).toMatch(MASK_OR_NOT_SET);
    expect(body.data[0].phone).toBe("+91 XXXXXXXX23");
    expect(JSON.stringify(body)).not.toContain("9829011223");
  });

  it("returns Not set, not a made-up number, for no phone", async () => {
    h.db.tenantMembership.findMany.mockResolvedValue([member("m2", null)]);
    const res = await employeesGET(new NextRequest("http://localhost/api/v1/employees"));
    const body = await res.json();
    expect(body.data[0].phone).toBe("Not set");
  });
});

describe("account", () => {
  beforeEach(() => {
    h.db.user.findUnique.mockResolvedValue({
      id: "u1",
      email: "me@example.com",
      displayName: "Me Myself",
      phone: FULL,
      authUserId: "a1",
    });
    h.db.tenantMembership.findUnique.mockResolvedValue({
      id: "m1",
      employeeCode: "E1",
      role: { key: "EMPLOYEE", name: "Employee" },
      department: null,
      designationRef: null,
      branch: { name: "HQ" },
      tenant: { name: "Co", slug: "co" },
      photoPath: null,
    });
  });

  it("GET masks", async () => {
    const res = await accountGET(new NextRequest("http://localhost/api/v1/account"));
    const body = await res.json();
    expect(body.data.phone).toBe("+91 XXXXXXXX23");
    expect(JSON.stringify(body)).not.toContain("9829011223");
  });

  it("GET offers Show on your own number and a masked open request", async () => {
    h.db.mobileChangeRequest.findFirst.mockResolvedValue({ newPhone: "+919876543210" });
    const res = await accountGET(new NextRequest("http://localhost/api/v1/account"));
    const body = await res.json();
    expect(body.data.canShowMobile).toBe(true);
    expect(body.data.canRequestMobileChange).toBe(true);
    expect(body.data.pendingMobileChange).toEqual({ newPhone: "+91 XXXXXXXX10" });
    expect(JSON.stringify(body)).not.toContain("9876543210");
    expect(JSON.stringify(body)).not.toContain("9829011223");
  });

  it("GET has no Show and no open request when there is no number or request", async () => {
    h.db.user.findUnique.mockResolvedValue({ id: "u1", email: null, displayName: "Me", phone: null });
    const body = await (await accountGET(new NextRequest("http://localhost/api/v1/account"))).json();
    expect(body.data.canShowMobile).toBe(false);
    expect(body.data.pendingMobileChange).toBeNull();
  });

  it("GET says Not set for no phone", async () => {
    h.db.user.findUnique.mockResolvedValue({ id: "u1", email: null, displayName: "Me", phone: null });
    const res = await accountGET(new NextRequest("http://localhost/api/v1/account"));
    expect((await res.json()).data.phone).toBe("Not set");
  });

  it("PUT ignores phone", async () => {
    h.db.user.update.mockResolvedValue({ id: "u1", displayName: "New Name", phone: FULL, email: "me@example.com" });
    const res = await accountPUT(
      new NextRequest("http://localhost/api/v1/account", {
        method: "PUT",
        body: JSON.stringify({ name: "New Name", phone: "+919000000000" }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.phone).toBe("+91 XXXXXXXX23");
    expect(h.db.user.update).toHaveBeenCalledTimes(1);
    const data = h.db.user.update.mock.calls[0][0].data;
    expect(data).toEqual({ displayName: "New Name" });
    expect("phone" in data).toBe(false);
    expect(h.db.user.findFirst).not.toHaveBeenCalled();
  });

  it("PUT with only a phone updates nothing and does not fail", async () => {
    const res = await accountPUT(
      new NextRequest("http://localhost/api/v1/account", {
        method: "PUT",
        body: JSON.stringify({ phone: "+919000000000" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(h.db.user.update).not.toHaveBeenCalled();
  });
});

describe("attendance roster", () => {
  it("masks", async () => {
    h.db.tenantMembership.findMany.mockResolvedValue([member("m2", FULL), member("m3", null)]);
    const res = await todayGET(new NextRequest("http://localhost/api/v1/attendance/today"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const roster = body.data.teamRoster as Array<{ phone: string }>;
    expect(roster).toHaveLength(2);
    for (const r of roster) expect(r.phone).toMatch(MASK_OR_NOT_SET);
    expect(JSON.stringify(body)).not.toContain("9829011223");
  });
});

describe("a failure is logged without the number", () => {
  // A database error can quote the values it was given.
  const leaky = Object.assign(new Error(`Unique constraint failed: phone=${FULL}`), { code: "P2002" });

  function logged(spy: { mock: { calls: unknown[][] } }): string {
    return spy.mock.calls.map((c) => c.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" ")).join("\n");
  }

  it("employees GET", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.db.tenantMembership.findMany.mockRejectedValue(leaky);
    const res = await employeesGET(new NextRequest("http://localhost/api/v1/employees"));
    expect(res.status).toBe(500);
    expect(spy).toHaveBeenCalled();
    expect(logged(spy)).not.toContain("9829011223");
    expect(logged(spy)).toContain("P2002");
    spy.mockRestore();
  });

  it("account GET", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.db.user.findUnique.mockRejectedValue(leaky);
    const res = await accountGET(new NextRequest("http://localhost/api/v1/account"));
    expect(res.status).toBe(500);
    expect(spy).toHaveBeenCalled();
    expect(logged(spy)).not.toContain("9829011223");
    spy.mockRestore();
  });
});
