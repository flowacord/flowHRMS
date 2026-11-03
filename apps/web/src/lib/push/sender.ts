import "server-only";

import { getDb } from "@/lib/db";
import {
  EXPO_RECEIPTS_URL,
  EXPO_SEND_URL,
  KEEP_FOR_MS,
  MAX_ATTEMPTS,
  RECEIPT_AFTER_MS,
  RECEIPT_BATCH,
  SEND_BATCH,
  STALE_AFTER_MS,
  buildMessage,
  chunk,
  receiptError,
  receiptGone,
  retryDelayMs,
  ticketOutcome,
  type ExpoReceipt,
  type ExpoTicket,
  type Outcome,
} from "./expo";

/**
 * The push sender (PUSH-NOTIFICATIONS.md §4): takes what is due from the
 * outbox, hands it to Expo, and records each answer. Runs straight after a
 * request that queued something (./outbox.ts sendSoon) and every minute
 * from cron (/api/push/send), which also asks for receipts and tidies up.
 *
 * Two senders can run at once. Each claims its rows first — pushing their
 * next try a few minutes out, under SKIP LOCKED — so no row goes to Expo
 * twice. A sender that dies mid-way leaves its rows to be claimed again
 * when that claim runs out.
 */

const HTTP_TIMEOUT_MS = 15_000;

interface Claimed {
  id: string;
  notificationId: string;
  deviceId: string;
  attempts: number;
  createdAt: Date;
}

async function claimDue(limit: number): Promise<Claimed[]> {
  // Timestamps are stored as UTC without a zone, as Prisma writes them. The
  // claim lasts 3 minutes: long enough to send a batch, short enough that a
  // crash costs little.
  return getDb().$queryRaw<Claimed[]>`
    UPDATE push_outbox
       SET "nextAttemptAt" = (now() AT TIME ZONE 'UTC') + interval '3 minutes',
           attempts = attempts + 1
     WHERE id IN (
       SELECT id FROM push_outbox
        WHERE status = 'PENDING' AND "nextAttemptAt" <= (now() AT TIME ZONE 'UTC')
        ORDER BY "nextAttemptAt"
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED)
    RETURNING id, "notificationId", "deviceId", attempts, "createdAt"`;
}

function expoHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Accept-Encoding": "gzip, deflate",
    "Content-Type": "application/json",
  };
  // Only if "enhanced security for push" is switched on for the Expo project.
  const token = process.env.EXPO_ACCESS_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function postToExpo<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: expoHeaders(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Expo answered ${res.status}`);
  return (await res.json()) as T;
}

async function record(row: Claimed, outcome: Outcome, now: Date): Promise<void> {
  const db = getDb();
  switch (outcome.kind) {
    case "sent":
      await db.pushOutbox.update({
        where: { id: row.id },
        data: { status: "SENT", ticketId: outcome.ticketId, sentAt: now, error: null },
      });
      return;
    case "gone":
      await db.$transaction([
        db.pushOutbox.update({ where: { id: row.id }, data: { status: "FAILED", error: outcome.error } }),
        db.pushDevice.update({ where: { id: row.deviceId }, data: { disabledAt: now } }),
      ]);
      return;
    case "retry":
      await db.pushOutbox.update({
        where: { id: row.id },
        data:
          row.attempts >= MAX_ATTEMPTS
            ? { status: "FAILED", error: outcome.error }
            : { error: outcome.error, nextAttemptAt: new Date(now.getTime() + retryDelayMs(row.attempts)) },
      });
      return;
    case "failed":
      await db.pushOutbox.update({ where: { id: row.id }, data: { status: "FAILED", error: outcome.error } });
      return;
  }
}

export interface SendSummary {
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
}

/** One pass over what is due now, up to `limit` messages. */
export async function sendDue(limit = SEND_BATCH * 2): Promise<SendSummary> {
  const summary: SendSummary = { claimed: 0, sent: 0, retrying: 0, failed: 0 };
  const rows = await claimDue(limit);
  summary.claimed = rows.length;
  if (rows.length === 0) return summary;

  const db = getDb();
  const [notifications, devices] = await Promise.all([
    db.notification.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.notificationId))] } },
      select: { id: true, tenantId: true, userId: true, title: true, body: true, href: true },
    }),
    db.pushDevice.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.deviceId))] } },
      select: { id: true, tenantId: true, userId: true, token: true, disabledAt: true },
    }),
  ]);
  const noticeById = new Map(notifications.map((n) => [n.id, n]));
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const now = new Date();

  const ready: Array<{ row: Claimed; message: ReturnType<typeof buildMessage> }> = [];
  const settle = async (row: Claimed, outcome: Outcome) => {
    await record(row, outcome, now);
    if (outcome.kind === "sent") summary.sent++;
    else if (outcome.kind === "retry" && row.attempts < MAX_ATTEMPTS) summary.retrying++;
    else summary.failed++;
  };

  for (const row of rows) {
    const notice = noticeById.get(row.notificationId);
    const device = deviceById.get(row.deviceId);
    if (!notice || !device || device.disabledAt) {
      await settle(row, { kind: "failed", error: "Phone no longer registered" });
    } else if (device.userId !== notice.userId || device.tenantId !== notice.tenantId) {
      // The phone changed hands after this was queued: not the new person's.
      await settle(row, { kind: "failed", error: "Phone now signed in as someone else" });
    } else if (now.getTime() - row.createdAt.getTime() > STALE_AFTER_MS) {
      await settle(row, { kind: "failed", error: "Too old to send" });
    } else {
      ready.push({ row, message: buildMessage(notice, device.token) });
    }
  }

  for (const batch of chunk(ready, SEND_BATCH)) {
    let tickets: ExpoTicket[] | null = null;
    let trouble = "";
    try {
      const answer = await postToExpo<{ data?: ExpoTicket[] }>(
        EXPO_SEND_URL,
        batch.map((b) => b.message),
      );
      tickets = answer.data ?? null;
      if (!tickets) trouble = "Expo's answer had no tickets";
    } catch (err) {
      trouble = err instanceof Error ? err.message : "Couldn't reach Expo";
    }
    await Promise.all(
      batch.map((b, i) =>
        settle(b.row, tickets ? ticketOutcome(tickets[i]) : { kind: "retry", error: trouble }),
      ),
    );
  }
  return summary;
}

/**
 * Receipts: did FCM or APNs take each message Expo accepted? A receipt saying
 * the app is gone switches the phone off; any other error is kept on the row,
 * for "why didn't my phone buzz?".
 */
export async function checkReceipts(): Promise<{ checked: number; gone: number }> {
  const db = getDb();
  const now = Date.now();
  const rows = await db.pushOutbox.findMany({
    where: {
      status: "SENT",
      receiptCheckedAt: null,
      ticketId: { not: null },
      sentAt: { lte: new Date(now - RECEIPT_AFTER_MS), gte: new Date(now - STALE_AFTER_MS) },
    },
    select: { id: true, deviceId: true, ticketId: true },
    orderBy: { sentAt: "asc" },
    take: RECEIPT_BATCH,
  });
  if (rows.length === 0) return { checked: 0, gone: 0 };

  const answer = await postToExpo<{ data?: Record<string, ExpoReceipt> }>(EXPO_RECEIPTS_URL, {
    ids: rows.map((r) => r.ticketId),
  });
  const receipts = answer.data ?? {};
  const checkedAt = new Date();
  let gone = 0;
  for (const row of rows) {
    const receipt = receipts[row.ticketId!];
    // Not ready yet: ask again next minute.
    if (!receipt) continue;
    const error = receiptError(receipt);
    if (receiptGone(receipt)) {
      gone++;
      await db.pushDevice.update({ where: { id: row.deviceId }, data: { disabledAt: checkedAt } });
    }
    await db.pushOutbox.update({ where: { id: row.id }, data: { receiptCheckedAt: checkedAt, error } });
  }
  return { checked: rows.length, gone };
}

/** Old rows go: sent and failed after 30 days, and phones switched off as long. */
export async function prune(): Promise<{ messages: number; devices: number }> {
  const db = getDb();
  const before = new Date(Date.now() - KEEP_FOR_MS);
  const [messages, devices] = await db.$transaction([
    db.pushOutbox.deleteMany({ where: { status: { not: "PENDING" }, createdAt: { lt: before } } }),
    db.pushDevice.deleteMany({ where: { disabledAt: { lt: before } } }),
  ]);
  return { messages: messages.count, devices: devices.count };
}

/** The cron run: send everything due (a few passes at most), then receipts and tidying. */
export async function runSender(): Promise<{
  send: SendSummary;
  receipts: { checked: number; gone: number } | { error: string };
  pruned: { messages: number; devices: number };
}> {
  const send: SendSummary = { claimed: 0, sent: 0, retrying: 0, failed: 0 };
  for (let pass = 0; pass < 5; pass++) {
    const s = await sendDue();
    send.claimed += s.claimed;
    send.sent += s.sent;
    send.retrying += s.retrying;
    send.failed += s.failed;
    if (s.claimed === 0) break;
  }
  let receipts: { checked: number; gone: number } | { error: string };
  try {
    receipts = await checkReceipts();
  } catch (err) {
    receipts = { error: err instanceof Error ? err.message : "Couldn't reach Expo" };
  }
  return { send, receipts, pruned: await prune() };
}
