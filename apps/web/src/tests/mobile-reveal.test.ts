/**
 * The Show button on a mobile number: who may press it, and what it leaves
 * behind. The policy is pure; revealMobile is checked with the database
 * and audit mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  target: { id: "user-t", phone: "+919876543210" } as { id: string; phone: string | null } | null,
  targetMembership: { id: "mem-t" } as { id: string } | null,
  scope: "all" as "all" | Set<string>,
  audit: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: state.audit }));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: vi.fn(async () => state.scope) }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    user: { findUnique: vi.fn(async () => state.target) },
    tenantMembership: { findFirst: vi.fn(async () => state.targetMembership) },
  }),
}));

import { canRevealMobile, revealMobile } from "@/lib/users/mobile-reveal";
import type { AppSession } from "@/lib/auth/types";

const ROLES = ["OWNER", "SUPER_ADMIN", "ADMIN", "HR", "MANAGER", "TEAM_LEADER", "EMPLOYEE", "VIEWER"];
const SCREENS = ["employee", "account", "platform"] as const;

describe("canRevealMobile", () => {
  for (const roleKey of ROLES) {
    for (const screen of SCREENS) {
      for (const inReportingLine of [true, false]) {
        for (const sameCompany of [true, false]) {
          const viewer = { userId: "v", roleKey, isPlatformAdmin: false };
          const expected =
            screen === "employee" &&
            sameCompany &&
            (["OWNER", "SUPER_ADMIN", "ADMIN", "HR"].includes(roleKey) ||
              (["MANAGER", "TEAM_LEADER"].includes(roleKey) && inReportingLine));
          it(`${roleKey} on ${screen}, line=${inReportingLine}, sameCompany=${sameCompany} -> ${expected}`, () => {
            expect(
              canRevealMobile({ viewer, targetUserId: "t", screen, inReportingLine, sameCompany }),
            ).toBe(expected);
          });
        }
      }
    }
  }

  it("account: only the person themselves", () => {
    const base = { screen: "account" as const, inReportingLine: false, sameCompany: true };
    const viewer = { userId: "u1", roleKey: "EMPLOYEE", isPlatformAdmin: false };
    expect(canRevealMobile({ ...base, viewer, targetUserId: "u1" })).toBe(true);
    expect(canRevealMobile({ ...base, viewer, targetUserId: "u2" })).toBe(false);
  });

  it("platform: only a platform admin, whatever the role", () => {
    const base = { screen: "platform" as const, inReportingLine: false, sameCompany: false, targetUserId: "t" };
    expect(canRevealMobile({ ...base, viewer: { userId: "v", roleKey: "EMPLOYEE", isPlatformAdmin: true } })).toBe(true);
    expect(canRevealMobile({ ...base, viewer: { userId: "v", roleKey: "OWNER", isPlatformAdmin: false } })).toBe(false);
  });
});

function session(roleKey: string, userId = "user-v"): AppSession {
  return {
    user: { id: userId, displayName: "V", email: null, isPlatformAdmin: false },
    tenant: { id: "tenant-1" },
    membership: { id: "mem-v", roleKey },
    source: "supabase",
  } as unknown as AppSession;
}

describe("revealMobile", () => {
  beforeEach(() => {
    state.audit.mockClear();
    state.target = { id: "user-t", phone: "+919876543210" };
    state.targetMembership = { id: "mem-t" };
    state.scope = "all";
  });

  it("writes an audit event without the number", async () => {
    const result = await revealMobile(session("HR"), "user-t", "employee");
    expect(result).toEqual({ ok: true, phone: "+919876543210" });
    expect(state.audit).toHaveBeenCalledTimes(1);
    const [, input] = state.audit.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(input).toMatchObject({
      action: "user.mobile_revealed",
      entityType: "user",
      entityId: "user-t",
      metadata: { screen: "employee" },
    });
    expect(JSON.stringify(input)).not.toMatch(/\d{4,}/);
  });

  it("refuses and does not audit when not allowed", async () => {
    const result = await revealMobile(session("EMPLOYEE"), "user-t", "employee");
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("9876");
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("refuses a manager for someone outside their line, allows inside it", async () => {
    state.scope = new Set(["other"]);
    expect((await revealMobile(session("MANAGER"), "user-t", "employee")).ok).toBe(false);
    expect(state.audit).not.toHaveBeenCalled();
    state.scope = new Set(["mem-t"]);
    expect((await revealMobile(session("MANAGER"), "user-t", "employee")).ok).toBe(true);
  });

  it("refuses when the target has no active membership in the viewer's company", async () => {
    state.targetMembership = null;
    expect((await revealMobile(session("HR"), "user-t", "employee")).ok).toBe(false);
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("refuses when there is no number to show", async () => {
    state.target = { id: "user-t", phone: null };
    expect((await revealMobile(session("HR"), "user-t", "employee")).ok).toBe(false);
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("account: own number only", async () => {
    expect((await revealMobile(session("EMPLOYEE", "user-t"), "user-t", "account")).ok).toBe(true);
    expect((await revealMobile(session("EMPLOYEE", "someone"), "user-t", "account")).ok).toBe(false);
  });
});
