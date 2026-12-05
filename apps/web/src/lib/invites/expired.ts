import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import { STATUS } from "@/lib/status";
import { computeInviteStatus } from "./policy";

/** The most invitations one "Send them all again" sends; the rest wait for the next press. */
export const BULK_RESEND_LIMIT = 50;

export interface ExpiredInvite {
  membershipId: string;
  userId: string;
  /** Their role key, for the "not above you" rule. */
  roleKey: string;
  name: string;
  email: string | null;
  phone: string | null;
  resendCount: number;
  lastResendAt: Date | null;
}

/**
 * Everyone whose latest invitation has expired and who hasn't joined, in
 * the order they were added: the people "Send them all again" is for.
 * `visible` is the viewer's record scope (null = the whole company), the
 * same rule as the Employees list.
 */
export async function expiredInvites(
  db: PrismaClient,
  tenantId: string,
  visible: string[] | null,
  now = new Date(),
): Promise<ExpiredInvite[]> {
  const members = await db.tenantMembership.findMany({
    where: { tenantId, status: "INVITED", ...(visible ? { id: { in: visible } } : {}) },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      userId: true,
      role: { select: { key: true } },
      user: { select: { displayName: true, email: true, phone: true } },
      invites: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { status: true, expiresAt: true, resendCount: true, lastResendAt: true },
      },
    },
  });
  return members
    .filter((m) => m.invites[0] && computeInviteStatus(m.invites[0], now).key === STATUS.inviteExpired.key)
    .map((m) => ({
      membershipId: m.id,
      userId: m.userId,
      roleKey: m.role.key,
      name: m.user.displayName,
      email: m.user.email || null,
      phone: m.user.phone,
      resendCount: m.invites[0]!.resendCount,
      lastResendAt: m.invites[0]!.lastResendAt,
    }));
}
