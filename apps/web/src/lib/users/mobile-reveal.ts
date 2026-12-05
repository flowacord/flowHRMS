import "server-only";

import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { loadRecordScope } from "@/lib/authz/record-scope";
import type { AppSession } from "@/lib/auth/types";

/**
 * The Show button on a mobile number. This is the ONLY place a full number
 * leaves the server: everything else carries the masked form (maskMobile).
 * Each reveal is audited ("user.mobile_revealed") with the screen it was
 * pressed on — never the number itself.
 */

export type RevealScreen = "employee" | "account" | "platform";

export interface RevealViewer {
  userId: string;
  roleKey: string;
  isPlatformAdmin: boolean;
}

const COMPANY_WIDE = new Set(["OWNER", "SUPER_ADMIN", "ADMIN", "HR"]);
const TEAM_ROLES = new Set(["MANAGER", "TEAM_LEADER"]);

/**
 * Who may see a full number, by screen:
 * - account: the person themselves;
 * - platform: a Flowacord platform admin;
 * - employee: in the same company, an Owner/Super Admin/Admin/HR, or a
 *   Manager/Team Leader for someone in their reporting line. Employees and
 *   Viewers never.
 */
export function canRevealMobile(input: {
  viewer: RevealViewer;
  targetUserId: string;
  screen: RevealScreen;
  inReportingLine: boolean;
  sameCompany: boolean;
}): boolean {
  const { viewer, screen } = input;
  if (screen === "account") return viewer.userId === input.targetUserId;
  if (screen === "platform") return viewer.isPlatformAdmin;
  if (screen === "employee") {
    if (!input.sameCompany) return false;
    if (COMPANY_WIDE.has(viewer.roleKey)) return true;
    return TEAM_ROLES.has(viewer.roleKey) && input.inReportingLine;
  }
  return false;
}

export type RevealResult = { ok: true; phone: string } | { ok: false; error: string };

const REFUSED = "You can't view this number.";

/** Flowacord support works as a hidden Owner; it is not a person who may see numbers. */
function isSupportSession(session: AppSession | null): boolean {
  return Boolean(session && (session.support || session.source === "support"));
}

/**
 * Whether a page should draw the Show button: the same rules the server
 * applies on the press (canRevealMobile), minus support sessions. Pages use
 * this so the decision is made in one place; the press is checked again.
 */
export function showMobileButton(input: {
  session: AppSession;
  targetUserId: string;
  hasPhone: boolean;
  screen: RevealScreen;
  inReportingLine?: boolean;
  sameCompany?: boolean;
}): boolean {
  const { session } = input;
  if (!input.hasPhone || isSupportSession(session)) return false;
  return canRevealMobile({
    viewer: {
      userId: session.user.id,
      roleKey: session.membership.roleKey,
      isPlatformAdmin: session.user.isPlatformAdmin,
    },
    targetUserId: input.targetUserId,
    screen: input.screen,
    inReportingLine: input.inReportingLine ?? false,
    sameCompany: input.sameCompany ?? false,
  });
}

/**
 * Whether a person's search box may match on mobile numbers. A number search
 * is an oracle: walking digit prefixes (the mask already gives the last two)
 * rebuilds the full number with no Show press and no audit. So it is allowed
 * only to someone who could Show every person they can list: the company-wide
 * Show roles, and a Manager/Team Leader, whose list is their reporting line
 * (record scope). Viewers, Employees, custom roles and support sessions search
 * by name, email and employee code only. Decided by canRevealMobile, so the
 * two rules cannot drift apart.
 */
export function canSearchByMobile(session: AppSession): boolean {
  if (isSupportSession(session)) return false;
  return canRevealMobile({
    viewer: {
      userId: session.user.id,
      roleKey: session.membership.roleKey,
      isPlatformAdmin: session.user.isPlatformAdmin,
    },
    // Anyone on their list: the list is already cut to their record scope,
    // so everyone on it is "in the line" for a team role.
    targetUserId: "",
    screen: "employee",
    inReportingLine: true,
    sameCompany: true,
  });
}

/**
 * Everything is worked out here from who is signed in; nothing comes from the
 * client but the screen (and, for "platform", which company's page it is).
 *
 * `session` is the person's company session; it is null for a platform admin
 * with no company, who can only use the "platform" screen (`opts.user`).
 */
export async function revealMobile(
  session: AppSession | null,
  targetUserId: string,
  screen: RevealScreen,
  opts: { tenantId?: string; user?: { id: string; isPlatformAdmin: boolean } } = {},
): Promise<RevealResult> {
  if (isSupportSession(session)) return { ok: false, error: REFUSED };
  const user = session?.user ?? opts.user;
  if (!user) return { ok: false, error: REFUSED };
  const db = getDb();

  if (screen === "platform") {
    // Only the owner's number, on that company's platform page: the target must
    // be an Owner member of the company named, and the viewer a platform admin.
    if (
      !opts.tenantId ||
      !canRevealMobile({
        viewer: { userId: user.id, roleKey: session?.membership.roleKey ?? "NONE", isPlatformAdmin: user.isPlatformAdmin },
        targetUserId,
        screen,
        inReportingLine: false,
        sameCompany: false,
      })
    ) {
      return { ok: false, error: REFUSED };
    }
    const owner = await db.tenantMembership.findFirst({
      where: {
        userId: targetUserId,
        tenantId: opts.tenantId,
        role: { key: "OWNER" },
        status: { not: "SUPPORT" },
      },
      select: { id: true },
    });
    if (!owner) return { ok: false, error: REFUSED };
    const target = await db.user.findUnique({ where: { id: targetUserId }, select: { id: true, phone: true } });
    if (!target?.phone) return { ok: false, error: "No mobile number is set." };
    // Written to the company's own log as Flowacord's doing, like every other platform action.
    await db.auditEvent.create({
      data: {
        tenantId: opts.tenantId,
        actorType: "PLATFORM",
        actorUserId: user.id,
        action: "user.mobile_revealed",
        entityType: "user",
        entityId: target.id,
        metadata: { screen },
      },
    });
    return { ok: true, phone: target.phone };
  }

  if (!session) return { ok: false, error: REFUSED };
  const viewer: RevealViewer = {
    userId: session.user.id,
    roleKey: session.membership.roleKey,
    isPlatformAdmin: session.user.isPlatformAdmin,
  };

  let sameCompany = false;
  let inReportingLine = false;
  if (screen === "employee") {
    // Anyone in the company whatever their status (invited, suspended, left):
    // record scope covers them all. Not the hidden support member.
    const membership = await db.tenantMembership.findFirst({
      where: { userId: targetUserId, tenantId: session.tenant.id, status: { not: "SUPPORT" } },
      select: { id: true },
    });
    if (membership) {
      sameCompany = true;
      const scope = await loadRecordScope(session);
      // Their own record is not "in the line": a manager sees their own on
      // the account screen.
      inReportingLine = scope === "all" || scope.has(membership.id);
    }
  }

  if (!canRevealMobile({ viewer, targetUserId, screen, inReportingLine, sameCompany })) {
    return { ok: false, error: REFUSED };
  }

  const target = await db.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, phone: true },
  });
  if (!target?.phone) return { ok: false, error: "No mobile number is set." };

  await recordAuditEvent(session, {
    action: "user.mobile_revealed",
    entityType: "user",
    entityId: target.id,
    metadata: { screen },
  });
  return { ok: true, phone: target.phone };
}
