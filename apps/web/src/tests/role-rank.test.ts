import { describe, expect, it, vi } from "vitest";
import {
  PRIVILEGE_RANK,
  ROLE_TEMPLATES,
  privilegeRank,
  rankFromPermissions,
  type PermissionKey,
} from "@/lib/catalog";
import { roleRankFn, customRoleRanks, rankLabel, lacksRolePermissions } from "@/lib/roles/rank";
import { roleEditRefusal } from "@/lib/roles/policy";
import { adminResetRefusal } from "@/lib/auth/password-reset";
import { statusChangeRefusal } from "@/lib/employees/guard";
import { mobileChangeDecisionRefusal } from "@/lib/authz/approvals";
import { mayRaiseMobileChange } from "@/lib/users/mobile-change/policy";

const perms = (key: string): PermissionKey[] => ROLE_TEMPLATES.find((r) => r.key === key)!.permissions;

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdmin: () => null }));
vi.mock("@/lib/db", () => ({ getDb: () => ({}) }));

describe("rankFromPermissions (custom roles)", () => {
  it("ranks a role with exactly Manager's permissions as 2", () => {
    expect(rankFromPermissions(perms("MANAGER"))).toBe(2);
  });

  it("caps at Admin (3) even when it holds Admin's permissions plus more, or everything", () => {
    const extra = [...perms("ADMIN"), "payroll.approve" as PermissionKey];
    expect(rankFromPermissions(extra)).toBe(3);
    expect(rankFromPermissions(perms("OWNER"))).toBe(3);
    expect(rankFromPermissions(perms("SUPER_ADMIN"))).toBe(3);
  });

  it("ranks a strict subset of Team Leader's permissions as 0", () => {
    expect(rankFromPermissions(perms("TEAM_LEADER").slice(0, -1))).toBe(0);
  });

  it("ranks Team Leader's full set as 1 and nothing as 0", () => {
    expect(rankFromPermissions(perms("TEAM_LEADER"))).toBe(1);
    expect(rankFromPermissions([])).toBe(0);
  });

  it("never reaches Super Admin or Owner", () => {
    for (const set of [perms("OWNER"), perms("SUPER_ADMIN")]) {
      expect(rankFromPermissions(set)).toBeLessThan(PRIVILEGE_RANK.SUPER_ADMIN!);
    }
  });
});

function fakeDb(rows: { key: string; perms: string[] }[]) {
  const findMany = vi.fn(async () =>
    rows.map((r) => ({ key: r.key, permissions: r.perms.map((k) => ({ permission: { key: k } })) })),
  );
  return { db: { role: { findMany } } as never, findMany };
}

describe("roleRankFn", () => {
  it("keeps built-in ranks fixed, whatever a company has edited them to", async () => {
    // A company-edited built-in (isSystem) is never in the custom list.
    const { db, findMany } = fakeDb([]);
    const rank = await roleRankFn(db, "tenant-1");
    expect(rank("EMPLOYEE")).toBe(0);
    expect(rank("MANAGER")).toBe(2);
    expect(rank("OWNER")).toBe(5);
    expect(rank("SUPER_ADMIN")).toBe(4);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect((findMany.mock.calls[0] as unknown[])[0]).toMatchObject({ where: { tenantId: "tenant-1", isSystem: false } });
  });

  it("ranks custom roles from their permissions, in one query", async () => {
    const { db, findMany } = fakeDb([
      { key: "CUSTOM_MGR", perms: perms("MANAGER") },
      { key: "CUSTOM_BIG", perms: [...perms("ADMIN"), "payroll.approve"] },
      { key: "CUSTOM_TL_LESS", perms: perms("TEAM_LEADER").slice(1) },
    ]);
    const rank = await roleRankFn(db, "t");
    expect(rank("CUSTOM_MGR")).toBe(2);
    expect(rank("CUSTOM_BIG")).toBe(3);
    expect(rank("CUSTOM_TL_LESS")).toBe(0);
    expect(rank("UNKNOWN")).toBe(0);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("a custom row that reuses a built-in key cannot change that built-in's rank", async () => {
    const { db } = fakeDb([{ key: "OWNER", perms: [] }]);
    const rank = await roleRankFn(db, "t");
    expect(rank("OWNER")).toBe(5);
  });

  it("customRoleRanks returns a plain map", async () => {
    const { db } = fakeDb([{ key: "C", perms: perms("HR") }]);
    expect((await customRoleRanks(db, "t")).get("C")).toBe(2);
  });
});

describe("rankLabel", () => {
  it("names the built-in role a custom role ranks like", () => {
    expect(rankLabel(2)).toBe("Manager");
    expect(rankLabel(3)).toBe("Admin");
    expect(rankLabel(1)).toBe("Team Leader");
    expect(rankLabel(0)).toBe("Employee");
  });
});

describe("callers use the real rank", () => {
  const rank = (k: string) => (k === "CUSTOM_ADMIN" ? 3 : k === "CUSTOM_MGR" ? 2 : privilegeRank(k));

  it("HR can no longer reset or change someone whose custom role ranks like Admin", () => {
    const base = { actorUserId: "a", targetUserId: "b", targetRoleKey: "CUSTOM_ADMIN" };
    // Before: the custom role counted as rank 0, so HR (2) passed.
    expect(adminResetRefusal({ ...base, actorRoleKey: "HR" })).toBeNull();
    expect(adminResetRefusal({ ...base, actorRoleKey: "HR", rank })).toMatch(/more access/);
    expect(adminResetRefusal({ ...base, actorRoleKey: "ADMIN", rank })).toBeNull();
    expect(
      statusChangeRefusal({
        actor: { userId: "a", roleKey: "HR" },
        person: { userId: "b", roleKey: "CUSTOM_ADMIN", status: "ACTIVE", name: "Asha" },
        nextStatus: "SUSPENDED",
        otherActiveOwners: 1,
        rank,
      }),
    ).toMatch(/more access than you/);
  });

  it("a custom Admin-like role may manage Manager-level people and levels, not Admin or above", () => {
    const edit = (key: string) =>
      roleEditRefusal({ actorRoleKey: "CUSTOM_ADMIN", actorRoleId: "me", role: { id: "r", key, name: key }, rank });
    expect(edit("MANAGER")).toBeNull();
    expect(edit("ADMIN")).toMatch(/more access/);
    expect(edit("SUPER_ADMIN")).toMatch(/more access/);
    expect(
      statusChangeRefusal({
        actor: { userId: "a", roleKey: "CUSTOM_ADMIN" },
        person: { userId: "b", roleKey: "MANAGER", status: "ACTIVE", name: "Asha" },
        nextStatus: "SUSPENDED",
        otherActiveOwners: 1,
        rank,
      }),
    ).toBeNull();
    // Without the real rank the same actor counted as 0 and was refused.
    expect(
      statusChangeRefusal({
        actor: { userId: "a", roleKey: "CUSTOM_ADMIN" },
        person: { userId: "b", roleKey: "MANAGER", status: "ACTIVE", name: "Asha" },
        nextStatus: "SUSPENDED",
        otherActiveOwners: 1,
      }),
    ).toMatch(/more access than you/);
  });

  it("number-change deciding and raising use the real rank", () => {
    const decide = (deciderKey: string, targetKey: string) =>
      mobileChangeDecisionRefusal({
        decider: { userId: "d", membershipId: "m1", roleKey: deciderKey },
        hasPermission: true,
        target: { userId: "t", membershipId: "m2", roleKey: targetKey },
        raisedById: "x",
        scope: "all",
        rank,
      });
    expect(decide("CUSTOM_ADMIN", "MANAGER")).toBeNull();
    expect(decide("CUSTOM_MGR", "ADMIN")).not.toBeNull();
    expect(decide("MANAGER", "CUSTOM_ADMIN")).not.toBeNull();
    expect(
      mayRaiseMobileChange({
        actorUserId: "a",
        targetUserId: "b",
        actorRoleKey: "HR",
        targetRoleKey: "CUSTOM_ADMIN",
        actorInReportingLine: true,
        rank,
      }),
    ).toBe(false);
  });
});

describe("you can't give what you don't have", () => {
  const ownerOnly = ROLE_TEMPLATES.find((r) => r.key === "OWNER")!.permissions.filter(
    (p) => !perms("ADMIN").includes(p),
  );
  const held = (key: string) => new Set<string>(perms(key));

  async function ranks() {
    const { db } = fakeDb([
      { key: "BIG", perms: [...perms("ADMIN"), ownerOnly[0]!] },
      { key: "ADMINISH", perms: perms("ADMIN") },
    ]);
    return roleRankFn(db, "t");
  }

  it("rates both custom roles Admin-level (the cap), so rank alone can't tell them apart", async () => {
    const rank = await ranks();
    expect(rank("BIG")).toBe(3);
    expect(rank("ADMINISH")).toBe(3);
  });

  it("refuses an Admin giving a custom role that holds an Owner-only permission", async () => {
    const rank = await ranks();
    expect(ownerOnly.length).toBeGreaterThan(0);
    expect(lacksRolePermissions(rank, { roleKey: "ADMIN", permissions: held("ADMIN") }, "BIG")).toBe(true);
  });

  it("allows an Owner, and an Admin for a custom role within its own permissions", async () => {
    const rank = await ranks();
    expect(lacksRolePermissions(rank, { roleKey: "OWNER", permissions: held("OWNER") }, "BIG")).toBe(false);
    expect(lacksRolePermissions(rank, { roleKey: "ADMIN", permissions: held("ADMIN") }, "ADMINISH")).toBe(false);
  });

  it("built-in roles are bounded by rank alone", async () => {
    const rank = await ranks();
    expect(lacksRolePermissions(rank, { roleKey: "ADMIN", permissions: held("ADMIN") }, "MANAGER")).toBe(false);
  });

  it("refuses managing or resetting someone whose custom role holds what the actor lacks", async () => {
    const rank = await ranks();
    const person = { userId: "b", roleKey: "BIG", status: "ACTIVE", name: "Asha" };
    expect(
      statusChangeRefusal({
        actor: { userId: "a", roleKey: "ADMIN", permissions: held("ADMIN") },
        person,
        nextStatus: "SUSPENDED",
        otherActiveOwners: 1,
        rank,
      }),
    ).toMatch(/permissions you don't have/);
    expect(
      statusChangeRefusal({
        actor: { userId: "a", roleKey: "OWNER", permissions: held("OWNER") },
        person,
        nextStatus: "SUSPENDED",
        otherActiveOwners: 1,
        rank,
      }),
    ).toBeNull();
    expect(
      adminResetRefusal({
        actorUserId: "a",
        targetUserId: "b",
        actorRoleKey: "ADMIN",
        targetRoleKey: "BIG",
        rank,
        actorPermissions: held("ADMIN"),
      }),
    ).toMatch(/permissions you don't have/);
    expect(
      adminResetRefusal({
        actorUserId: "a",
        targetUserId: "b",
        actorRoleKey: "ADMIN",
        targetRoleKey: "ADMINISH",
        rank,
        actorPermissions: held("ADMIN"),
      }),
    ).toBeNull();
  });

  it("a role key like 'constructor' is not mistaken for a built-in", async () => {
    expect(privilegeRank("constructor")).toBe(0);
    const { db } = fakeDb([]);
    expect((await roleRankFn(db, "t"))("toString")).toBe(0);
  });
});
