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

/** Everything is worked out here from the session; nothing comes from the client but the screen. */
export async function revealMobile(
  session: AppSession,
  targetUserId: string,
  screen: RevealScreen,
): Promise<RevealResult> {
  const db = getDb();
  const viewer: RevealViewer = {
    userId: session.user.id,
    roleKey: session.membership.roleKey,
    isPlatformAdmin: session.user.isPlatformAdmin,
  };

  let sameCompany = false;
  let inReportingLine = false;
  if (screen === "employee") {
    const membership = await db.tenantMembership.findFirst({
      where: { userId: targetUserId, tenantId: session.tenant.id, status: "ACTIVE" },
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
