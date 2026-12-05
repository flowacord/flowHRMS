import type { AppSession } from "@/lib/auth/types";
import { ROLE_TEMPLATES, builtInRank, rankFromPermissions } from "@/lib/catalog";

/**
 * The real rank of a role (one rule for every "nobody may grant or manage a
 * role above their own" check).
 *
 * - A built-in role (Owner, Super Admin, Admin, HR, Manager, Team Leader,
 *   Employee, Viewer) has its fixed rank (PRIVILEGE_RANK), however a company
 *   has edited its permissions.
 * - A company's own role ranks like the highest built-in role up to Admin
 *   whose default permissions it fully holds (rankFromPermissions).
 *
 * `privilegeRank(key)` alone knows only the built-ins, so it gave every
 * custom role rank 0. Load a RankFn once per request and pass it down.
 */

/** Rank of a role key in one company. */
export type RankFn = ((roleKey: string) => number) & {
  /** A company's own roles by key and the permissions each holds (set by roleRankFn). */
  customPermissions?: ReadonlyMap<string, readonly string[]>;
};

export const GIVE_REFUSAL = "You can't give a role with permissions you don't have.";
export const MANAGE_REFUSAL = "They have permissions you don't have, so only someone who has them can change this.";

/**
 * "You can't give what you don't have": true when `roleKey` is a company's own
 * role holding a permission the actor lacks. The Owner is exempt. Built-in
 * roles are bounded by rank alone.
 */
export function lacksRolePermissions(
  rank: RankFn,
  actor: { roleKey: string; permissions: ReadonlySet<string> },
  roleKey: string,
): boolean {
  if (actor.roleKey === "OWNER") return false;
  const held = rank.customPermissions?.get(roleKey);
  if (!held) return false;
  return held.some((p) => !actor.permissions.has(p));
}

/**
 * "Not above you": why an actor may not act on the account of someone holding
 * `targetRoleKey` (reset their password, hand them a sign-in link). One rule
 * for both: the person's role must not rank above the actor's, and a company's
 * own role must not hold a permission the actor lacks (the Owner is exempt
 * from the second). Null means allowed.
 */
export function roleAboveActor(
  rank: RankFn,
  actor: { roleKey: string; permissions: ReadonlySet<string> },
  targetRoleKey: string,
): "RANK" | "PERMISSIONS" | null {
  if (rank(targetRoleKey) > rank(actor.roleKey)) return "RANK";
  if (lacksRolePermissions(rank, actor, targetRoleKey)) return "PERMISSIONS";
  return null;
}

/** Plain refusal for an invitation link (WhatsApp, Send again) for someone above the actor. */
export function inviteRoleRefusal(
  rank: RankFn,
  actor: { roleKey: string; permissions: ReadonlySet<string> },
  targetRoleKey: string,
): string | null {
  const why = roleAboveActor(rank, actor, targetRoleKey);
  if (why === "RANK") return "You can't invite someone with more access than you.";
  if (why === "PERMISSIONS") return "You can't invite someone who has permissions you don't have.";
  return null;
}

/** The minimal slice of the database client this needs (and a test can fake). */
interface RoleReader {
  role: {
    findMany(args: {
      where: { tenantId: string; isSystem: boolean };
      select: { key: true; permissions: { select: { permission: { select: { key: true } } } } };
    }): Promise<{ key: string; permissions: { permission: { key: string } }[] }[]>;
  };
}

/** Select this on a role to rank it with rankOfRole (used for roles in other companies). */
export const ROLE_RANK_SELECT = {
  key: true,
  isSystem: true,
  permissions: { select: { permission: { select: { key: true } } } },
} as const;

/** A role row loaded with ROLE_RANK_SELECT. */
export interface RankableRole {
  key: string;
  isSystem?: boolean;
  permissions: { permission: { key: string } }[];
}

/** Rank of one loaded role: built-ins keep their fixed rank, others rank by permissions. */
export function rankOfRole(role: RankableRole): number {
  const fixed = builtInRank(role.key);
  if (fixed !== undefined) return fixed;
  return rankFromPermissions(role.permissions.map((p) => p.permission.key));
}

/**
 * The ranks of a company's own roles, by key: one query, however many people
 * a list shows. Built-in keys are never in it.
 */
export async function customRoleRanks(db: unknown, tenantId: string): Promise<Map<string, number>> {
  return (await customRoles(db, tenantId)).ranks;
}

async function customRoles(
  db: unknown,
  tenantId: string,
): Promise<{ ranks: Map<string, number>; permissions: Map<string, readonly string[]> }> {
  const rows = await (db as RoleReader).role.findMany({
    where: { tenantId, isSystem: false },
    select: { key: true, permissions: { select: { permission: { select: { key: true } } } } },
  });
  const ranks = new Map<string, number>();
  const permissions = new Map<string, readonly string[]>();
  for (const row of rows) {
    if (builtInRank(row.key) !== undefined) continue;
    ranks.set(row.key, rankOfRole(row));
    permissions.set(row.key, row.permissions.map((p) => p.permission.key));
  }
  return { ranks, permissions };
}

/** A RankFn for one company. */
export async function roleRankFn(db: unknown, tenantId: string): Promise<RankFn> {
  const { ranks, permissions } = await customRoles(db, tenantId);
  const fn: RankFn = (roleKey) => builtInRank(roleKey) ?? ranks.get(roleKey) ?? 0;
  fn.customPermissions = permissions;
  return fn;
}

/** A RankFn for the company the session is working in. */
export async function sessionRankFn(session: Pick<AppSession, "tenant">): Promise<RankFn> {
  const { getDb } = await import("@/lib/db");
  return roleRankFn(getDb(), session.tenant.id);
}

/** The built-in role name a rank number stands for, for "Ranks like: …". */
export function rankLabel(rank: number): string {
  const byRank: Record<number, string> = { 0: "EMPLOYEE", 1: "TEAM_LEADER", 2: "MANAGER", 3: "ADMIN" };
  const key = byRank[Math.min(Math.max(rank, 0), 3)]!;
  return ROLE_TEMPLATES.find((r) => r.key === key)!.name;
}
