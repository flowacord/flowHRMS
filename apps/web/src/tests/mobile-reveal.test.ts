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
  membershipWhere: vi.fn((_where: unknown) => {}),
  ownerMembership: { id: "mem-owner" } as { id: string } | null,
  platformAudit: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: state.audit }));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: vi.fn(async () => state.scope) }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    user: { findUnique: vi.fn(async () => state.target) },
    tenantMembership: {
      findFirst: vi.fn(async (args: { where: { role?: unknown } }) => {
        state.membershipWhere(args.where);
        return args.where.role ? state.ownerMembership : state.targetMembership;
      }),
    },
    auditEvent: { create: state.platformAudit },
  }),
}));

import { canRevealMobile, canSearchByMobile, revealMobile, showMobileButton } from "@/lib/users/mobile-reveal";
import { buildRevealRequest } from "@/components/users/MaskedMobile";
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

  it("looks the target up in the viewer's company, any status but support", async () => {
    await revealMobile(session("HR"), "user-t", "employee");
    expect(state.membershipWhere).toHaveBeenCalledWith({
      userId: "user-t",
      tenantId: "tenant-1",
      status: { not: "SUPPORT" },
    });
  });

  it("refuses a support session on every screen, without auditing", async () => {
    const support = { ...session("OWNER"), source: "support", support: { sessionId: "s" } } as unknown as AppSession;
    for (const screen of SCREENS) {
      expect((await revealMobile(support, "user-t", screen, { tenantId: "tenant-9" })).ok).toBe(false);
    }
    expect(state.audit).not.toHaveBeenCalled();
    expect(state.platformAudit).not.toHaveBeenCalled();
  });

  describe("platform screen", () => {
    const admin = { id: "admin-1", isPlatformAdmin: true };
    beforeEach(() => {
      state.platformAudit.mockClear();
      state.ownerMembership = { id: "mem-owner" };
    });

    it("refuses a non-admin", async () => {
      const r = await revealMobile(session("OWNER"), "user-t", "platform", {
        tenantId: "tenant-9",
        user: { id: "x", isPlatformAdmin: false },
      });
      expect(r.ok).toBe(false);
      expect(state.platformAudit).not.toHaveBeenCalled();
    });

    it("refuses someone who is not an Owner of that company", async () => {
      state.ownerMembership = null;
      const r = await revealMobile(null, "user-t", "platform", { tenantId: "tenant-9", user: admin });
      expect(r.ok).toBe(false);
      expect(state.platformAudit).not.toHaveBeenCalled();
    });

    it("refuses when no company is named", async () => {
      expect((await revealMobile(null, "user-t", "platform", { user: admin })).ok).toBe(false);
    });

    it("lets an admin with no company membership see the owner, audited into the owner's company as PLATFORM", async () => {
      const r = await revealMobile(null, "user-t", "platform", { tenantId: "tenant-9", user: admin });
      expect(r).toEqual({ ok: true, phone: "+919876543210" });
      expect(state.membershipWhere).toHaveBeenLastCalledWith({
        userId: "user-t",
        tenantId: "tenant-9",
        role: { key: "OWNER" },
        status: { not: "SUPPORT" },
      });
      expect(state.platformAudit).toHaveBeenCalledWith({
        data: {
          tenantId: "tenant-9",
          actorType: "PLATFORM",
          actorUserId: "admin-1",
          action: "user.mobile_revealed",
          entityType: "user",
          entityId: "user-t",
          metadata: { screen: "platform" },
        },
      });
      expect(state.audit).not.toHaveBeenCalled();
    });
  });
});

describe("showMobileButton", () => {
  it("is off for a support session even as Owner", () => {
    const support = { ...session("OWNER"), source: "support", support: { sessionId: "s" } } as unknown as AppSession;
    expect(
      showMobileButton({ session: support, targetUserId: "t", hasPhone: true, screen: "employee", sameCompany: true }),
    ).toBe(false);
  });
  it("is on for HR in the company, off with no number", () => {
    const args = { session: session("HR"), targetUserId: "t", screen: "employee" as const, sameCompany: true };
    expect(showMobileButton({ ...args, hasPhone: true })).toBe(true);
    expect(showMobileButton({ ...args, hasPhone: false })).toBe(false);
  });
});

describe("canSearchByMobile", () => {
  // Searching by number rebuilds the number digit by digit, so it is allowed
  // only to someone who could Show everyone they can list.
  for (const roleKey of ["OWNER", "SUPER_ADMIN", "ADMIN", "HR", "MANAGER", "TEAM_LEADER"]) {
    it(`${roleKey} may search by number`, () => {
      expect(canSearchByMobile(session(roleKey))).toBe(true);
    });
  }
  for (const roleKey of ["VIEWER", "EMPLOYEE", "PAYROLL_CLERK"]) {
    it(`${roleKey} may not (name, email and code only)`, () => {
      expect(canSearchByMobile(session(roleKey))).toBe(false);
    });
  }
  it("a support session may not, even as Owner", () => {
    const support = { ...session("OWNER"), source: "support", support: { sessionId: "s" } } as unknown as AppSession;
    expect(canSearchByMobile(support)).toBe(false);
  });
});

describe("the Show request", () => {
  it("names the page's company with x-tenant-id, not the account's oldest one", () => {
    const r = buildRevealRequest("u1", "employee", "tenant-2");
    expect(r.init.headers["x-tenant-id"]).toBe("tenant-2");
    expect(JSON.parse(r.init.body)).toEqual({ screen: "employee" });
  });
  it("on the platform screen sends the company in the body and no header", () => {
    const r = buildRevealRequest("u1", "platform", "tenant-9");
    expect(r.init.headers["x-tenant-id"]).toBeUndefined();
    expect(JSON.parse(r.init.body)).toEqual({ screen: "platform", tenantId: "tenant-9" });
  });
});
