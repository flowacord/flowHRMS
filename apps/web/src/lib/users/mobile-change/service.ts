import "server-only";

import { NextRequest } from "next/server";
import { maskMobile } from "@flowhrms/validation";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import type { AppSession } from "@/lib/auth/types";
import { raiseActionRequest } from "@/lib/actions/service";
import type { Recipient } from "@/lib/actions/audience";
import {
  ALREADY_DECIDED,
  MOBILE_CHANGE_OWN,
  MOBILE_CHANGE_RAISER,
  mobileChangeDecisionRefusal,
} from "@/lib/authz/approvals";
import { approversInScope, loadRecordScope } from "@/lib/authz/record-scope";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { enabledModuleKeys } from "@/lib/authz/flags";
import { seesWholeCompany } from "@/lib/authz/scope";
import { roleRankFn, sessionRankFn } from "@/lib/roles/rank";
import { notify } from "@/lib/notifications";
import { maskPhonesInText } from "@/lib/audit/mask-phones";
import { withMobileChangeAllowance } from "@/lib/users/mobile-lock";
import { checkRateLimit } from "@/lib/security/rate-limiter";
import {
  cleanReason,
  MOBILE_CHANGE_NOT_ALLOWED,
  MOBILE_CHANGE_NOTE_MAX,
  MOBILE_CHANGE_NOTE_NEEDED,
  MOBILE_CHANGE_OPEN,
  MOBILE_CHANGE_PERMISSION,
  MOBILE_CHANGE_RAISE_LIMIT,
  MOBILE_CHANGE_REASON_NEEDED,
  MOBILE_CHANGE_SUBJECT,
  MOBILE_CHANGE_TAKEN,
  MOBILE_CHANGE_TOO_MANY,
  mobileChangeAllowanceReason,
  mobileChangeHref,
  mobileChangeRefusal,
  toIndianMobileE164,
} from "./policy";

/**
 * Number-change requests — the server side of spec 2026-12-05-mobile-number
 * §6.1–§6.4 and §6.7. The rules are in ./policy.ts and
 * lib/authz/approvals.ts (mobileChangeDecisionRefusal); the server actions
 * in ./actions.ts only resolve who is asking and call in here.
 *
 * One request, one vote per company. A person can belong to several
 * companies and their number belongs to them, not to one company: each
 * company the person is in gets a MobileChangeVote and its own approval
 * tile (an ActionRequest, subject "mobile_change" + the request id). The
 * number changes only when every company has approved; one rejection
 * rejects the lot.
 *
 * Flowacord ("platform") items: when nobody in a company may decide — a sole
 * Owner's own number, a lone Admin — no tile is raised there. The vote keeps
 * its tenantId and is a platform item for as long as nobody in that company
 * may decide it NOW: the audience rule is run again against the company's
 * current memberships, roles, permissions and rank, and a company with the
 * Employees module off counts as having nobody (companyCanDecide). The test
 * is made when it is read, not stored, so a vote never gets stuck because
 * its approvers left, lost the permission or were outranked after the raise.
 *
 * Numbers: only the masked form (maskMobile) goes into tiles, notices,
 * errors, logs and the "requested" audit event. The "changed" audit row
 * keeps the full old and new numbers so a mistake can be traced and undone;
 * screens showing it must mask them.
 */

type Tx = Prisma.TransactionClient;

const OPEN_MEMBERSHIP_STATUSES = ["ACTIVE", "INVITED", "SUSPENDED"] as const;
const LIVE_TILE_STATUSES = ["PENDING", "SNOOZED"] as const;

export const MOBILE_CHANGE_GONE = "That request is no longer available.";
export const MOBILE_CHANGE_CANT_DECIDE = "You can't decide this request.";
export const MOBILE_CHANGE_COMPANY_DECIDES = "This request is waiting for the company to decide.";

/** Thrown inside a transaction to undo it and answer with a message. */
class Refusal extends Error {}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "P2002";
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/**
 * Serialises everything that reads and writes one request, and returns its
 * status as it stands once the lock is held (null: it is gone). Every path
 * locks the person's user row first, then the request — raising, deciding,
 * leaving and closing an account all take them in that order, so two of
 * them can never wait on each other in a circle.
 */
async function lockRequest(tx: Tx, userId: string, requestId: string): Promise<string | null> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  const rows = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT status::text AS status FROM mobile_change_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
  return rows[0]?.status ?? null;
}

/** Someone other than the person already holds this number (any row, any status). */
async function phoneTaken(client: Pick<Tx, "user">, phone: string, userId: string): Promise<boolean> {
  const holder = await client.user.findFirst({
    where: { phone, id: { not: userId } },
    select: { id: true },
  });
  return Boolean(holder);
}

interface Actor {
  userId: string | null;
  type: "USER" | "PLATFORM" | "SYSTEM";
}

async function auditEach(
  tx: Tx,
  tenantIds: readonly string[],
  actor: Actor,
  event: {
    action: string;
    entityId: string;
    before?: object;
    after?: object;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  for (const tenantId of new Set(tenantIds)) {
    await tx.auditEvent.create({
      data: {
        tenantId,
        actorUserId: actor.userId,
        actorType: actor.type,
        action: event.action,
        entityType: "user",
        entityId: event.entityId,
        before: event.before as Prisma.InputJsonValue | undefined,
        after: event.after as Prisma.InputJsonValue | undefined,
        metadata: event.metadata as Prisma.InputJsonValue,
      },
    });
  }
}

/** Close the request's tiles — in one company, or all of them. */
async function resolveTiles(
  tx: Tx,
  requestId: string,
  resolution: string,
  by: string | null,
  tenantId?: string,
): Promise<void> {
  await tx.actionRequest.updateMany({
    where: {
      subjectType: MOBILE_CHANGE_SUBJECT,
      subjectId: requestId,
      status: { in: [...LIVE_TILE_STATUSES] },
      ...(tenantId ? { tenantId } : {}),
    },
    data: {
      status: "RESOLVED",
      resolvedAt: new Date(),
      resolvedByUserId: by,
      resolution,
    },
  });
}

/* ------------------------------------------------------------------------
 * Who is asked
 * --------------------------------------------------------------------- */

/**
 * Who in this company is asked to decide: active holders of the approval
 * permission who pass mobileChangeDecisionRefusal — never the person or the
 * raiser, at least the person's rank, Managers and Team Leaders only for
 * their reporting line. Empty means it goes to Flowacord.
 */
export async function mobileChangeAudience(
  tenantId: string,
  target: { userId: string; membershipId: string; roleKey: string; displayName: string },
  raisedById: string,
): Promise<Recipient[]> {
  const rank = await roleRankFn(getDb(), tenantId);
  const holders = await getDb().tenantMembership.findMany({
    where: {
      tenantId,
      status: "ACTIVE",
      role: { permissions: { some: { permission: { key: MOBILE_CHANGE_PERMISSION } } } },
    },
    select: { id: true, userId: true, role: { select: { key: true } } },
  });
  const eligible = holders
    .filter((h) => h.userId !== target.userId && h.userId !== raisedById)
    .filter((h) => rank(h.role.key) >= rank(target.roleKey))
    .map((h) => ({ membershipId: h.id, userId: h.userId, roleKey: h.role.key }));
  const inScope = await approversInScope(tenantId, target.membershipId, eligible);

  const seen = new Set<string>();
  const recipients: Recipient[] = [];
  for (const a of inScope) {
    if (seen.has(a.userId)) continue;
    seen.add(a.userId);
    recipients.push({
      userId: a.userId,
      reason: seesWholeCompany(a.roleKey)
        ? "You approve number changes for this company."
        : `${firstName(target.displayName)} is in your team.`,
    });
  }
  return recipients;
}

/* ------------------------------------------------------------------------
 * Raise
 * --------------------------------------------------------------------- */

export type RaiseMobileChangeResult = { ok: true; requestId: string } | { ok: false; error: string };

/**
 * Raise a change to `targetUserId`'s number, by the person themselves or by
 * someone above them in the session's company. One request; one vote and
 * one tile in every company the person belongs to.
 */
export async function raiseMobileChange(
  session: AppSession,
  input: { targetUserId: string; newPhone: string; reason: string },
): Promise<RaiseMobileChangeResult> {
  // Flowacord support is not someone above the person (as for Show).
  if (session.support || session.source === "support") return { ok: false, error: MOBILE_CHANGE_NOT_ALLOWED };

  const reason = cleanReason(input.reason);
  if (!reason) return { ok: false, error: MOBILE_CHANGE_REASON_NEEDED };

  // Every raise looks the new number up ("already in use"), so it is limited
  // per person asking — here, the one path the website action and the phone
  // API both take. The limit is keyed on the user, so the request below only
  // stands in for the limiter's (unused) caller address.
  const limit = await checkRateLimit(new NextRequest("http://localhost/mobile-changes"), {
    action: "mobile-change:raise",
    identifier: session.user.id,
    ...MOBILE_CHANGE_RAISE_LIMIT,
  });
  if (!limit.allowed) return { ok: false, error: MOBILE_CHANGE_TOO_MANY };

  const db = getDb();
  const [targetHere, target] = await Promise.all([
    db.tenantMembership.findFirst({
      where: { tenantId: session.tenant.id, userId: input.targetUserId, status: { in: [...OPEN_MEMBERSHIP_STATUSES] } },
      select: { id: true, role: { select: { key: true } } },
    }),
    db.user.findUnique({
      where: { id: input.targetUserId },
      select: { id: true, phone: true, status: true, displayName: true },
    }),
  ]);
  if (!targetHere || !target || target.status === "DELETED") {
    return { ok: false, error: MOBILE_CHANGE_NOT_ALLOWED };
  }

  const scope = await loadRecordScope(session);
  const newPhone = toIndianMobileE164(input.newPhone);
  const [open, taken] = await Promise.all([
    db.mobileChangeRequest.findFirst({
      where: { userId: target.id, status: "PENDING" },
      select: { id: true },
    }),
    newPhone ? phoneTaken(db, newPhone, target.id) : Promise.resolve(false),
  ]);

  const refusal = mobileChangeRefusal({
    actorUserId: session.user.id,
    targetUserId: target.id,
    actorRoleKey: session.membership.roleKey,
    targetRoleKey: targetHere.role.key,
    actorInReportingLine: scope === "all" || scope.has(targetHere.id),
    hasOpenRequest: Boolean(open),
    newPhone: input.newPhone,
    currentPhone: target.phone,
    newPhoneTaken: taken,
    rank: await sessionRankFn(session),
  });
  if (refusal || !newPhone) return { ok: false, error: refusal ?? MOBILE_CHANGE_NOT_ALLOWED };

  // Every company the person is in, whatever their status short of having left.
  const memberships = await db.tenantMembership.findMany({
    where: { userId: target.id, status: { in: [...OPEN_MEMBERSHIP_STATUSES] } },
    select: { id: true, tenantId: true, role: { select: { key: true } } },
  });

  const oldMasked = maskMobile(target.phone);
  const newMasked = maskMobile(newPhone);

  let requestId: string;
  try {
    requestId = await db.$transaction(async (tx) => {
      // One open request per person, even when two people press at once.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${target.id}::uuid FOR UPDATE`;
      const already = await tx.mobileChangeRequest.findFirst({
        where: { userId: target.id, status: "PENDING" },
        select: { id: true },
      });
      if (already) throw new Refusal(MOBILE_CHANGE_OPEN);

      const request = await tx.mobileChangeRequest.create({
        data: {
          userId: target.id,
          oldPhone: target.phone ?? "",
          newPhone,
          reason,
          requestedById: session.user.id,
        },
      });
      for (const m of memberships) {
        await tx.mobileChangeVote.create({ data: { requestId: request.id, tenantId: m.tenantId } });
      }
      await auditEach(tx, memberships.map((m) => m.tenantId), { userId: session.user.id, type: "USER" }, {
        action: "user.mobile_change_requested",
        entityId: target.id,
        metadata: {
          requestId: request.id,
          oldPhone: oldMasked,
          newPhone: newMasked,
          reason,
          requestedBy: session.user.id,
          companies: memberships.length,
        },
      });
      return request.id;
    });
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, error: error.message };
    throw error;
  }

  // The tiles, one per company. Where nobody may decide, none is raised and
  // the vote is a Flowacord item (listPlatformMobileChangeItems).
  for (const m of memberships) {
    const recipients = await mobileChangeAudience(
      m.tenantId,
      { userId: target.id, membershipId: m.id, roleKey: m.role.key, displayName: target.displayName },
      session.user.id,
    );
    if (recipients.length === 0) continue;
    await raiseActionRequest({
      tenantId: m.tenantId,
      kind: "MOBILE_CHANGE",
      subjectType: MOBILE_CHANGE_SUBJECT,
      subjectId: requestId,
      aboutMembershipId: m.id,
      title: `${target.displayName} — mobile number change`,
      body: `From ${oldMasked} to ${newMasked}. Reason: ${maskPhonesInText(reason)}`,
      href: mobileChangeHref(requestId),
      actorUserId: session.user.id,
      recipients,
    });
  }

  return { ok: true, requestId };
}

/* ------------------------------------------------------------------------
 * Flowacord items
 * --------------------------------------------------------------------- */

export interface PlatformMobileChangeItem {
  requestId: string;
  voteId: string;
  tenantId: string;
  tenantName: string;
  userId: string;
  displayName: string;
  /** Masked; the platform page shows masked numbers only. */
  oldPhone: string;
  newPhone: string;
  reason: string;
  requestedById: string;
  createdAt: Date;
}

/**
 * Whether anyone in this company may decide the request right now. Worked
 * out from the company as it is now — memberships, roles, permissions and
 * rank (mobileChangeAudience) — never from the tile raised earlier, whose
 * recipients may since have lost the permission, changed role or left. A
 * company whose Employees module is off has nobody: its tiles are hidden
 * (lib/actions/service.ts loadActionTiles), so nobody there would see it.
 */
async function companyCanDecide(
  tenantId: string,
  request: { userId: string; requestedById: string },
): Promise<boolean> {
  const db = getDb();
  const [target, user] = await Promise.all([
    db.tenantMembership.findFirst({
      where: { tenantId, userId: request.userId },
      select: { id: true, role: { select: { key: true } } },
    }),
    db.user.findUnique({ where: { id: request.userId }, select: { displayName: true } }),
  ]);
  if (!target || !user) return false;
  if (!(await employeesModuleOn(tenantId, request.userId))) return false;
  const audience = await mobileChangeAudience(
    tenantId,
    { userId: request.userId, membershipId: target.id, roleKey: target.role.key, displayName: user.displayName },
    request.requestedById,
  );
  return audience.length > 0;
}

async function employeesModuleOn(tenantId: string, userId: string): Promise<boolean> {
  return enabledModuleKeys(await loadEntitlements(tenantId, userId)).includes("EMPLOYEES");
}

/**
 * Pending votes nobody in their company can decide — for the Flowacord
 * platform page ("Mobile change requests"). Platform admins decide them
 * with decideMobileChangeAction and the vote's tenantId.
 */
export async function listPlatformMobileChangeItems(): Promise<PlatformMobileChangeItem[]> {
  const votes = await getDb().mobileChangeVote.findMany({
    where: { decision: "PENDING", request: { status: "PENDING" } },
    select: {
      id: true,
      tenantId: true,
      tenant: { select: { name: true } },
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
  const items: typeof votes = [];
  for (const v of votes) {
    if (!(await companyCanDecide(v.tenantId, v.request))) items.push(v);
  }
  return items.map((v) => ({
      requestId: v.request.id,
      voteId: v.id,
      tenantId: v.tenantId,
      tenantName: v.tenant.name,
      userId: v.request.userId,
      displayName: v.request.user.displayName,
      oldPhone: maskMobile(v.request.oldPhone),
      newPhone: maskMobile(v.request.newPhone),
      reason: maskPhonesInText(v.request.reason),
      requestedById: v.request.requestedById,
      createdAt: v.request.createdAt,
    }));
}

/** Whether this company's vote on the request is a Flowacord item now. */
export async function isPlatformMobileChangeItem(requestId: string, tenantId: string): Promise<boolean> {
  const vote = await getDb().mobileChangeVote.findFirst({
    where: { requestId, tenantId, decision: "PENDING", request: { status: "PENDING" } },
    select: { request: { select: { userId: true, requestedById: true } } },
  });
  return Boolean(vote) && !(await companyCanDecide(tenantId, vote!.request));
}

/* ------------------------------------------------------------------------
 * Decide
 * --------------------------------------------------------------------- */

export type DecideMobileChangeResult = { ok: true; final: boolean } | { ok: false; error: string };

interface RequestRow {
  id: string;
  userId: string;
  oldPhone: string;
  newPhone: string;
  reason: string;
  requestedById: string;
}

/**
 * Every company has approved: change the number. Runs inside the caller's
 * transaction, after the request row is locked. The number is checked
 * again (someone may have taken it since the request was raised); a
 * refusal throws, which undoes the whole transaction and leaves the old
 * number in place.
 */
async function finalise(tx: Tx, request: RequestRow, decidedById: string | null, actor: Actor): Promise<void> {
  if (await phoneTaken(tx, request.newPhone, request.userId)) throw new Refusal(MOBILE_CHANGE_TAKEN);

  await withMobileChangeAllowance(tx, mobileChangeAllowanceReason(request.id), () =>
    tx.user.update({ where: { id: request.userId }, data: { phone: request.newPhone } }),
  );
  const now = new Date();
  await tx.mobileChangeRequest.updateMany({
    where: { id: request.id, status: "PENDING" },
    data: { status: "APPROVED", decidedById, decidedAt: now },
  });
  await resolveTiles(tx, request.id, "Approved", decidedById);

  // Invitation links that went to the old number stop working (§6.5): the
  // WhatsApp ones (channel LINK). Emailed invitations never carried the
  // number, so they stay valid.
  const memberships = await tx.tenantMembership.findMany({
    where: { userId: request.userId },
    select: { id: true },
  });
  if (memberships.length > 0) {
    await tx.employeeInvite.updateMany({
      where: { membershipId: { in: memberships.map((m) => m.id) }, channel: "LINK", status: "PENDING" },
      data: { status: "REVOKED", revokedAt: now },
    });
  }

  const approvedIn = (
    await tx.mobileChangeVote.findMany({
      where: { requestId: request.id, decision: "APPROVED" },
      select: { tenantId: true },
    })
  ).map((v) => v.tenantId);

  // The stored row keeps the full numbers so a mistake can be traced and
  // undone; screens that show it mask them (§6.4).
  await auditEach(tx, approvedIn, actor, {
    action: "user.mobile_changed",
    entityId: request.userId,
    before: { phone: request.oldPhone },
    after: { phone: request.newPhone },
    metadata: {
      reason: request.reason,
      requestedBy: request.requestedById,
      decidedBy: decidedById,
      requestId: request.id,
    },
  });
  await notify.mobileChanged(tx, approvedIn, request.userId, request.newPhone);
}

/**
 * Who is deciding. A company decision needs the session to be in the
 * vote's company and pass mobileChangeDecisionRefusal there; a platform
 * admin decides only a Flowacord item.
 */
export interface MobileChangeDeciders {
  /** The company session, when its company is the vote's. */
  session: AppSession | null;
  /** The signed-in person's own identity, when they are a platform admin. */
  platformAdmin: { userId: string } | null;
}

async function companyRefusal(
  session: AppSession,
  request: RequestRow,
  tenantId: string,
): Promise<string | null> {
  if (session.tenant.id !== tenantId || session.support || session.source === "support") {
    return MOBILE_CHANGE_CANT_DECIDE;
  }
  const target = await getDb().tenantMembership.findFirst({
    where: { tenantId, userId: request.userId },
    select: { id: true, role: { select: { key: true } } },
  });
  if (!target) return MOBILE_CHANGE_CANT_DECIDE;
  // Its tiles are hidden there, and it is then a Flowacord item (companyCanDecide).
  if (!(await employeesModuleOn(tenantId, request.userId))) return MOBILE_CHANGE_CANT_DECIDE;
  return mobileChangeDecisionRefusal({
    decider: { userId: session.user.id, membershipId: session.membership.id, roleKey: session.membership.roleKey },
    hasPermission: session.permissions.has(MOBILE_CHANGE_PERMISSION),
    target: { userId: request.userId, membershipId: target.id, roleKey: target.role.key },
    raisedById: request.requestedById,
    scope: await loadRecordScope(session),
    rank: await sessionRankFn(session),
  });
}

/**
 * Decide one company's vote. The first decision in a company wins: the
 * write is conditional on the vote still pending, inside a transaction
 * that holds the request's lock, so two approvers pressing at once cannot
 * both succeed and two companies approving at once cannot both miss the
 * final approval.
 */
export async function decideMobileChange(
  deciders: MobileChangeDeciders,
  input: { requestId: string; tenantId: string; decision: "APPROVED" | "REJECTED"; note?: string },
): Promise<DecideMobileChangeResult> {
  const note = input.note?.trim() || null;
  if (input.decision === "REJECTED" && !note) return { ok: false, error: MOBILE_CHANGE_NOTE_NEEDED };
  if (note && note.length > MOBILE_CHANGE_NOTE_MAX) {
    return { ok: false, error: `Keep the note under ${MOBILE_CHANGE_NOTE_MAX} characters.` };
  }

  const db = getDb();
  const vote = await db.mobileChangeVote.findFirst({
    where: { requestId: input.requestId, tenantId: input.tenantId },
    select: {
      id: true,
      decision: true,
      request: {
        select: { id: true, userId: true, oldPhone: true, newPhone: true, reason: true, requestedById: true, status: true },
      },
    },
  });
  if (!vote) return { ok: false, error: MOBILE_CHANGE_GONE };
  if (vote.request.status !== "PENDING" || vote.decision !== "PENDING") return { ok: false, error: ALREADY_DECIDED };
  const request: RequestRow = vote.request;

  // Who is acting: someone in the company, else Flowacord for its items.
  let actor: Actor | null = null;
  let refusal: string | null = MOBILE_CHANGE_CANT_DECIDE;
  if (deciders.session && deciders.session.tenant.id === input.tenantId) {
    refusal = await companyRefusal(deciders.session, request, input.tenantId);
    if (!refusal) actor = { userId: deciders.session.user.id, type: "USER" };
  }
  if (!actor && deciders.platformAdmin) {
    const id = deciders.platformAdmin.userId;
    if (id === request.userId || id === request.requestedById) {
      refusal = id === request.userId ? MOBILE_CHANGE_OWN : MOBILE_CHANGE_RAISER;
    } else if (!(await isPlatformMobileChangeItem(request.id, input.tenantId))) {
      refusal = refusal === MOBILE_CHANGE_CANT_DECIDE ? MOBILE_CHANGE_COMPANY_DECIDES : refusal;
    } else {
      actor = { userId: id, type: "PLATFORM" };
    }
  }
  if (!actor) return { ok: false, error: refusal ?? MOBILE_CHANGE_CANT_DECIDE };
  const acting: Actor = actor;
  const decidedById = acting.userId;

  try {
    const final = await db.$transaction(async (tx) => {
      const status = await lockRequest(tx, request.userId, request.id);
      if (status !== "PENDING") throw new Refusal(ALREADY_DECIDED);
      const now = new Date();
      const landed = await tx.mobileChangeVote.updateMany({
        where: { id: vote.id, decision: "PENDING" },
        data: { decision: input.decision, decidedById, decidedAt: now, note },
      });
      if (landed.count === 0) throw new Refusal(ALREADY_DECIDED);

      await auditEach(tx, [input.tenantId], acting, {
        action: "user.mobile_change_decided",
        entityId: request.userId,
        metadata: { requestId: request.id, decision: input.decision, note, decidedBy: decidedById },
      });

      if (input.decision === "REJECTED") {
        // One company's no is the whole request's no.
        await tx.mobileChangeRequest.updateMany({
          where: { id: request.id, status: "PENDING" },
          data: { status: "REJECTED", decidedById, decidedAt: now, decisionNote: note },
        });
        await tx.mobileChangeVote.updateMany({
          where: { requestId: request.id, decision: "PENDING" },
          data: { decision: "CANCELLED", decidedAt: now },
        });
        await resolveTiles(tx, request.id, "Rejected", decidedById, input.tenantId);
        await resolveTiles(tx, request.id, "Cancelled: another company rejected it", decidedById);
        return true;
      }

      const waiting = await tx.mobileChangeVote.count({
        where: { requestId: request.id, decision: "PENDING" },
      });
      if (waiting > 0) {
        await resolveTiles(tx, request.id, "Approved", decidedById, input.tenantId);
        return false;
      }
      await finalise(tx, request, decidedById, acting);
      return true;
    });
    return { ok: true, final };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, error: error.message };
    // Someone took the number between the check and the write.
    if (isUniqueViolation(error)) return { ok: false, error: MOBILE_CHANGE_TAKEN };
    throw error;
  }
}

/* ------------------------------------------------------------------------
 * Leaving
 * --------------------------------------------------------------------- */

/** Cancel one pending request, its votes and tiles, and record it. The caller holds the lock. */
async function cancelPendingRequest(
  tx: Tx,
  requestId: string,
  userId: string,
  tenantIds: readonly string[],
  now: Date,
  decisionNote: string,
): Promise<void> {
  await tx.mobileChangeRequest.updateMany({
    where: { id: requestId, status: "PENDING" },
    data: { status: "CANCELLED", decidedAt: now, decisionNote },
  });
  await tx.mobileChangeVote.updateMany({
    where: { requestId, decision: "PENDING" },
    data: { decision: "CANCELLED", decidedAt: now },
  });
  await resolveTiles(tx, requestId, "Cancelled", null);
  await auditEach(tx, tenantIds, { userId: null, type: "SYSTEM" }, {
    action: "user.mobile_change_cancelled",
    entityId: userId,
    metadata: { requestId, reason: decisionNote },
  });
}

/**
 * Cancel the person's pending number change, whatever company it is waiting
 * on (closing an account, §6.8). Takes the locks in the usual order (the
 * person's row, then the request) and does nothing if no request is pending
 * once they are held — so it is safe after applyLeaving has already
 * cancelled it.
 */
export async function cancelOpenMobileChangeFor(userId: string, tx: Tx, decisionNote: string): Promise<void> {
  const open = await tx.mobileChangeRequest.findFirst({ where: { userId, status: "PENDING" }, select: { id: true } });
  if (!open) return;
  if ((await lockRequest(tx, userId, open.id)) !== "PENDING") return;
  const votes = await tx.mobileChangeVote.findMany({ where: { requestId: open.id }, select: { tenantId: true } });
  await cancelPendingRequest(tx, open.id, userId, votes.map((v) => v.tenantId), new Date(), decisionNote);
}

export const MOBILE_CHANGE_NO_LONGER_AVAILABLE = "The new number is no longer available.";

/**
 * The person has left this company (lib/employees/leaving.ts applyLeaving,
 * inside its transaction): its approval is no longer needed (§6.7).
 *
 * - That company's vote is cancelled and its tile closed — an approval it
 *   gave too, since a company they have left no longer counts.
 * - No vote left (they have left every company), or the account is being
 *   closed: the request is cancelled.
 * - Every remaining vote approved: the number changes now. If someone has
 *   taken the number meanwhile, the request is cancelled instead — this
 *   must never stop the person leaving.
 *
 * Everything happens under the request's lock, and only if the request is
 * still pending once the lock is held: a decision that committed while
 * this waited is left exactly as it was.
 */
export async function dropMobileChangeVotesFor(userId: string, tenantId: string, tx: Tx): Promise<void> {
  const open = await tx.mobileChangeRequest.findFirst({
    where: { userId, status: "PENDING" },
    select: { id: true, userId: true, oldPhone: true, newPhone: true, reason: true, requestedById: true },
  });
  if (!open) return;
  if ((await lockRequest(tx, userId, open.id)) !== "PENDING") return;

  const now = new Date();
  await tx.mobileChangeVote.updateMany({
    where: { requestId: open.id, tenantId, decision: { in: ["PENDING", "APPROVED"] } },
    data: { decision: "CANCELLED", decidedAt: now },
  });
  await resolveTiles(tx, open.id, "Cancelled: they left the company", null, tenantId);

  const [remaining, user, votes] = await Promise.all([
    tx.mobileChangeVote.findMany({
      where: { requestId: open.id, decision: { not: "CANCELLED" } },
      select: { decision: true, decidedById: true, decidedAt: true },
    }),
    tx.user.findUnique({ where: { id: userId }, select: { status: true } }),
    tx.mobileChangeVote.findMany({ where: { requestId: open.id }, select: { tenantId: true } }),
  ]);

  const cancel = (decisionNote: string) =>
    cancelPendingRequest(tx, open.id, userId, votes.map((v) => v.tenantId), now, decisionNote);

  if (user?.status === "DELETED") return cancel("The account was closed.");
  if (remaining.length === 0) return cancel("They left every company.");
  if (remaining.some((v) => v.decision !== "APPROVED")) return;

  // Checked under the person's lock; the write can still lose to someone
  // else taking the number, so it runs inside a savepoint that a unique
  // violation rolls back to, and leaving goes on.
  if (await phoneTaken(tx, open.newPhone, userId)) return cancel(MOBILE_CHANGE_NO_LONGER_AVAILABLE);
  const last = [...remaining].sort((a, b) => (b.decidedAt?.getTime() ?? 0) - (a.decidedAt?.getTime() ?? 0))[0];
  await tx.$executeRaw`SAVEPOINT mobile_change_finalise`;
  try {
    await finalise(tx, open, last?.decidedById ?? null, { userId: null, type: "SYSTEM" });
    await tx.$executeRaw`RELEASE SAVEPOINT mobile_change_finalise`;
  } catch (error) {
    if (!isUniqueViolation(error) && !(error instanceof Refusal)) throw error;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT mobile_change_finalise`;
    await cancel(MOBILE_CHANGE_NO_LONGER_AVAILABLE);
  }
}
