import type { AppSession } from "@/lib/auth/types";
import { PRIVILEGE_RANK, ROLE_TEMPLATES, rankFromPermissions } from "@/lib/catalog";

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
export type RankFn = (roleKey: string) => number;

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
  const fixed = PRIVILEGE_RANK[role.key];
  if (fixed !== undefined) return fixed;
  return rankFromPermissions(role.permissions.map((p) => p.permission.key));
}

/**
 * The ranks of a company's own roles, by key: one query, however many people
 * a list shows. Built-in keys are never in it.
 */
export async function customRoleRanks(db: unknown, tenantId: string): Promise<Map<string, number>> {
  const rows = await (db as RoleReader).role.findMany({
    where: { tenantId, isSystem: false },
    select: { key: true, permissions: { select: { permission: { select: { key: true } } } } },
  });
  const ranks = new Map<string, number>();
  for (const row of rows) {
    if (PRIVILEGE_RANK[row.key] !== undefined) continue;
    ranks.set(row.key, rankOfRole(row));
  }
  return ranks;
}

/** A RankFn for one company. */
export async function roleRankFn(db: unknown, tenantId: string): Promise<RankFn> {
  const custom = await customRoleRanks(db, tenantId);
  return (roleKey) => PRIVILEGE_RANK[roleKey] ?? custom.get(roleKey) ?? 0;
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
