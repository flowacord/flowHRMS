import "server-only";

import { maskMobile } from "@flowhrms/validation";
import { getDb } from "@/lib/db";
import type { AppSession } from "@/lib/auth/types";
import { mobileChangeDecisionRefusal } from "@/lib/authz/approvals";
import { roleRankFn } from "@/lib/roles/rank";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { enabledModuleKeys } from "@/lib/authz/flags";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { maskPhonesInText } from "@/lib/audit/mask-phones";
import { MOBILE_CHANGE_PERMISSION } from "./policy";

/**
 * The number-change page's list: this company's votes still waiting that
 * the person looking may decide RIGHT NOW. Worked out from their current
 * role, permission and reporting line with mobileChangeDecisionRefusal (the
 * rule the decision itself applies), not from who was sent a tile — someone
 * who became eligible after the request was raised has no tile but is
 * listed here. Only masked numbers leave this function.
 */
export interface DecidableMobileChange {
  requestId: string;
  tenantId: string;
  displayName: string;
  oldPhone: string;
  newPhone: string;
  reason: string;
  requestedByName: string;
  createdAt: Date;
}

export async function listDecidableMobileChanges(session: AppSession): Promise<DecidableMobileChange[]> {
  // Flowacord support does not decide for a company, and a company with the
  // Employees module off has nobody (its votes are Flowacord's).
  if (session.support || session.source === "support") return [];
  const tenantId = session.tenant.id;
  const entitlements = await loadEntitlements(tenantId, session.user.id);
  if (!enabledModuleKeys(entitlements).includes("EMPLOYEES")) return [];

  const db = getDb();
  const votes = await db.mobileChangeVote.findMany({
    where: { tenantId, decision: "PENDING", request: { status: "PENDING" } },
    select: {
      request: {
        select: {
          id: true,
          userId: true,
          oldPhone: true,
          newPhone: true,
          reason: true,
          requestedById: true,
          createdAt: true,
          user: { select: { displayName: true } },
        },
      },
    },
    orderBy: { request: { createdAt: "asc" } },
  });
  if (votes.length === 0) return [];

  const members = await db.tenantMembership.findMany({
    where: { tenantId, userId: { in: votes.map((v) => v.request.userId) } },
    select: { id: true, userId: true, role: { select: { key: true } } },
  });
  const raisers = await db.user.findMany({
    where: { id: { in: [...new Set(votes.map((v) => v.request.requestedById))] } },
    select: { id: true, displayName: true },
  });
  const raiserName = new Map(raisers.map((u) => [u.id, u.displayName]));
  const memberOf = new Map(members.map((m) => [m.userId, m]));
  const scope = await loadRecordScope(session);
  const rank = await roleRankFn(db, tenantId);

  const items: DecidableMobileChange[] = [];
  for (const { request } of votes) {
    const target = memberOf.get(request.userId);
    if (!target) continue;
    const refusal = mobileChangeDecisionRefusal({
      decider: { userId: session.user.id, membershipId: session.membership.id, roleKey: session.membership.roleKey },
      hasPermission: session.permissions.has(MOBILE_CHANGE_PERMISSION),
      target: { userId: request.userId, membershipId: target.id, roleKey: target.role.key },
      raisedById: request.requestedById,
      scope,
      rank,
    });
    if (refusal) continue;
    items.push({
      requestId: request.id,
      tenantId,
      displayName: request.user.displayName,
      oldPhone: maskMobile(request.oldPhone),
      newPhone: maskMobile(request.newPhone),
      reason: maskPhonesInText(request.reason),
      requestedByName: raiserName.get(request.requestedById) ?? "Someone",
      createdAt: request.createdAt,
    });
  }
  return items;
}
