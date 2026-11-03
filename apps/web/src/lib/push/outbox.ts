import "server-only";

import { after } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { isFeatureOn } from "@/lib/authz/flags";
import { eventWanted } from "@/lib/notifications/channels";
import { getPolicy } from "@/lib/policies";
import {
  DEFAULT_QUIET_HOURS,
  type NotificationEventKey,
  type NotificationPolicy,
} from "@/lib/settings/constants";
import { pushNotBefore } from "./expo";
import { sendDue } from "./sender";

/**
 * Queueing a push (PUSH-NOTIFICATIONS.md §3). Called by notify() inside the
 * transaction that writes the notice, so a notice and its pushes are saved
 * together or not at all — the transactional outbox. Sending is separate
 * (./sender.ts): straight after the request, and every minute from cron.
 */

export interface PushOptions {
  /** The settings matrix row this notice belongs to, when it has one. */
  event?: NotificationEventKey;
  /** Sent through quiet hours: something the person must see now. */
  urgent?: boolean;
}

/** How many pushes were queued to go now (not held for quiet hours). */
export async function queuePushes(
  tx: Prisma.TransactionClient,
  notification: { id: string; tenantId: string; userId: string; createdAt: Date },
  options: PushOptions = {},
): Promise<number> {
  const { tenantId, userId } = notification;
  const devices = await tx.pushDevice.findMany({
    where: { tenantId, userId, disabledAt: null },
    select: { id: true },
  });
  // Most people have no phone signed in: nothing else to look up.
  if (devices.length === 0) return 0;

  const [entitlements, policy, tenant] = await Promise.all([
    loadEntitlements(tenantId, userId),
    getPolicy<NotificationPolicy>(tenantId, "notifications"),
    tx.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } }),
  ]);
  if (!isFeatureOn(entitlements, "NOTIFICATIONS", "push")) return 0;
  if (options.event && !eventWanted(policy?.matrix, options.event, "push")) return 0;

  const at = notification.createdAt;
  const notBefore = options.urgent
    ? at
    : pushNotBefore(at, tenant?.timezone ?? "Asia/Kolkata", policy?.quietHours ?? DEFAULT_QUIET_HOURS);

  await tx.pushOutbox.createMany({
    data: devices.map((d) => ({
      tenantId,
      notificationId: notification.id,
      deviceId: d.id,
      nextAttemptAt: notBefore,
    })),
  });
  return notBefore <= at ? devices.length : 0;
}

/**
 * Send what is due once the response has gone, so the phone buzzes within
 * seconds without making anyone wait. Outside a request (a script) there is
 * no "after": the cron run picks it up within a minute.
 */
export function sendSoon(): void {
  try {
    after(async () => {
      try {
        await sendDue();
      } catch (err) {
        console.error("[PUSH_SEND_AFTER]", err instanceof Error ? err.message : err);
      }
    });
  } catch {
    // Not inside a request.
  }
}

/**
 * The phone `token` now belongs to this person in this company: the app
 * calls this after sign-in, on opening, and after switching company. One
 * row per phone, so whoever signed in last is the one it buzzes for. When
 * the phone changes hands, what was still waiting for the last person is
 * dropped: it was theirs, not the new person's.
 */
export async function registerDevice(input: {
  tenantId: string;
  userId: string;
  token: string;
  platform: string;
}): Promise<void> {
  const now = new Date();
  await getDb().$transaction(async (tx) => {
    const existing = await tx.pushDevice.findUnique({
      where: { token: input.token },
      select: { id: true, tenantId: true, userId: true },
    });
    if (!existing) {
      await tx.pushDevice.create({ data: { ...input, lastSeenAt: now } });
      return;
    }
    if (existing.userId !== input.userId || existing.tenantId !== input.tenantId) {
      await tx.pushOutbox.deleteMany({ where: { deviceId: existing.id, status: "PENDING" } });
    }
    await tx.pushDevice.update({
      where: { id: existing.id },
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        platform: input.platform,
        lastSeenAt: now,
        disabledAt: null,
      },
    });
  });
}

/** Signing out: this phone stops buzzing for this person. Theirs only. */
export async function forgetDevice(userId: string, token: string): Promise<void> {
  await getDb().pushDevice.deleteMany({ where: { token, userId } });
}
