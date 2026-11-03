/**
 * Talking to Expo's push service (PUSH-NOTIFICATIONS.md §4), and the rules
 * for what to do with its answers. Pure: no database, no network — the
 * sender (./sender.ts) does both and asks here what each answer means.
 *
 * Expo passes each message to Google's FCM (Android) or Apple's APNs. Its
 * answer comes in two steps: a ticket straight away (accepted, or refused
 * and why), then a receipt some minutes later (did FCM or APNs take it).
 */

export const EXPO_SEND_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";

/** Expo takes at most 100 messages per request, and 1,000 receipt ids. */
export const SEND_BATCH = 100;
export const RECEIPT_BATCH = 1000;

/** Tries before a message is given up on. */
export const MAX_ATTEMPTS = 5;
/** A notice this old is no longer worth a buzz; it is still in the app. */
export const STALE_AFTER_MS = 24 * 60 * 60_000;
/** Expo keeps receipts for a day; ask after 15 minutes, when most are ready. */
export const RECEIPT_AFTER_MS = 15 * 60_000;
/** Sent and failed rows are kept this long, for "why didn't my phone buzz?". */
export const KEEP_FOR_MS = 30 * 24 * 60 * 60_000;

const TOKEN = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{8,}\]$/;

export function isExpoPushToken(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && TOKEN.test(value);
}

export interface PushMessage {
  to: string;
  title: string;
  body?: string;
  /** Read by the app when the notification is tapped. */
  data: { notificationId: string; href: string | null };
  sound: "default";
  priority: "high";
  /** The Android channel the app creates (apps/mobile/lib/push.ts). */
  channelId: "default";
}

export function buildMessage(
  notification: { id: string; title: string; body: string | null; href: string | null },
  token: string,
): PushMessage {
  return {
    to: token,
    title: notification.title,
    ...(notification.body ? { body: notification.body } : {}),
    data: { notificationId: notification.id, href: notification.href },
    sound: "default",
    priority: "high",
    channelId: "default",
  };
}

export type ExpoTicket =
  | { status: "ok"; id: string }
  | { status: "error"; message?: string; details?: { error?: string } };

export type ExpoReceipt =
  | { status: "ok" }
  | { status: "error"; message?: string; details?: { error?: string } };

/**
 * What to do with one message after Expo answered.
 * - sent: accepted; keep the ticket to ask for the receipt.
 * - gone: the app is no longer on that phone; stop sending to it.
 * - retry: worth trying again later (rate limit, Expo or FCM trouble, or
 *   FCM credentials not set up yet — fixing those needs no new message).
 * - failed: will never go, however often it is tried.
 */
export type Outcome =
  | { kind: "sent"; ticketId: string }
  | { kind: "gone"; error: string }
  | { kind: "retry"; error: string }
  | { kind: "failed"; error: string };

const NEVER_GOES = new Set(["MessageTooBig", "InvalidProviderToken"]);

function describe(answer: { message?: string; details?: { error?: string } }): string {
  return (answer.details?.error ?? answer.message ?? "Unknown error").slice(0, 300);
}

export function ticketOutcome(ticket: ExpoTicket | undefined): Outcome {
  if (!ticket) return { kind: "retry", error: "No ticket in Expo's answer" };
  if (ticket.status === "ok") return { kind: "sent", ticketId: ticket.id };
  const code = ticket.details?.error;
  if (code === "DeviceNotRegistered") return { kind: "gone", error: describe(ticket) };
  if (code && NEVER_GOES.has(code)) return { kind: "failed", error: describe(ticket) };
  return { kind: "retry", error: describe(ticket) };
}

/** A receipt only matters when it says the phone is gone. */
export function receiptGone(receipt: ExpoReceipt | undefined): boolean {
  return receipt?.status === "error" && receipt.details?.error === "DeviceNotRegistered";
}

export function receiptError(receipt: ExpoReceipt | undefined): string | null {
  return receipt?.status === "error" ? describe(receipt) : null;
}

/** 1, 5, 15, 60 minutes, then 4 hours: past Expo's or FCM's bad patch. */
const WAITS_MIN = [1, 5, 15, 60, 240];

export function retryDelayMs(attempts: number): number {
  const i = Math.min(Math.max(attempts, 1), WAITS_MIN.length) - 1;
  return WAITS_MIN[i] * 60_000;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Minutes past midnight at `at` in the company's time zone. */
function localMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/**
 * When a push written at `at` may go out: straight away, or when the
 * company's quiet hours end. Quiet hours may run past midnight (21:00 to
 * 07:00); a window that starts and ends at the same minute is no window.
 */
export function pushNotBefore(
  at: Date,
  timeZone: string,
  quiet: { enabled: boolean; fromMinutes: number; toMinutes: number },
): Date {
  const { enabled, fromMinutes: from, toMinutes: to } = quiet;
  if (!enabled || from === to) return at;
  const now = localMinutes(at, timeZone);
  const inside = from < to ? now >= from && now < to : now >= from || now < to;
  if (!inside) return at;
  const minutesLeft = (to - now + 1440) % 1440;
  const intoMinute = at.getTime() % 60_000;
  return new Date(at.getTime() - intoMinute + minutesLeft * 60_000);
}
