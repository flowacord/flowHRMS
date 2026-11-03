import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_ATTEMPTS,
  buildMessage,
  chunk,
  isExpoPushToken,
  pushNotBefore,
  receiptGone,
  retryDelayMs,
  ticketOutcome,
} from "@/lib/push/expo";
import { eventWanted } from "@/lib/notifications/channels";
import { isFeatureOn } from "@/lib/authz/flags";

/**
 * Push notifications (PUSH-NOTIFICATIONS.md): what Expo's answers mean, when
 * quiet hours hold a push, what the company's settings allow, and the
 * sender's handling of a batch — including a phone that changed hands.
 */

const quiet = { enabled: true, fromMinutes: 21 * 60, toMinutes: 7 * 60 };
const IST = "Asia/Kolkata";

describe("tokens and messages", () => {
  it("takes Expo push tokens and nothing else", () => {
    expect(isExpoPushToken("ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]")).toBe(true);
    expect(isExpoPushToken("ExpoPushToken[abcdEFGH1234_-]")).toBe(true);
    expect(isExpoPushToken("ExponentPushToken[]")).toBe(false);
    expect(isExpoPushToken("fcm-device-token")).toBe(false);
    expect(isExpoPushToken(`ExponentPushToken[${"a".repeat(300)}]`)).toBe(false);
    expect(isExpoPushToken(42)).toBe(false);
  });

  it("carries the notice's link for the app to open, and leaves out an empty body", () => {
    const m = buildMessage({ id: "n1", title: "Leave approved", body: null, href: "/leave" }, "ExponentPushToken[t]");
    expect(m).toEqual({
      to: "ExponentPushToken[t]",
      title: "Leave approved",
      data: { notificationId: "n1", href: "/leave" },
      sound: "default",
      priority: "high",
      channelId: "default",
    });
  });

  it("splits a batch at Expo's limit", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 100)).toEqual([]);
  });
});

describe("Expo's answers", () => {
  it("keeps the ticket of an accepted message", () => {
    expect(ticketOutcome({ status: "ok", id: "abc" })).toEqual({ kind: "sent", ticketId: "abc" });
  });

  it("switches a phone off when the app is gone from it", () => {
    expect(
      ticketOutcome({ status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } }).kind,
    ).toBe("gone");
    expect(receiptGone({ status: "error", details: { error: "DeviceNotRegistered" } })).toBe(true);
    expect(receiptGone({ status: "error", details: { error: "MessageRateExceeded" } })).toBe(false);
    expect(receiptGone({ status: "ok" })).toBe(false);
  });

  it("tries again after a rate limit, missing FCM credentials, or no answer", () => {
    for (const error of ["MessageRateExceeded", "InvalidCredentials", undefined]) {
      expect(ticketOutcome({ status: "error", message: "x", details: { error } }).kind).toBe("retry");
    }
    expect(ticketOutcome(undefined).kind).toBe("retry");
  });

  it("gives up at once on a message that can never go", () => {
    expect(ticketOutcome({ status: "error", details: { error: "MessageTooBig" } }).kind).toBe("failed");
  });

  it("waits longer after each try", () => {
    const waits = Array.from({ length: MAX_ATTEMPTS }, (_, i) => retryDelayMs(i + 1) / 60_000);
    expect(waits).toEqual([1, 5, 15, 60, 240]);
    expect(retryDelayMs(99)).toBe(240 * 60_000);
  });
});

describe("quiet hours", () => {
  it("sends straight away in the day", () => {
    const at = new Date("2026-11-03T06:00:00Z"); // 11:30 am IST
    expect(pushNotBefore(at, IST, quiet)).toEqual(at);
  });

  it("holds a push at 10:15 pm until 7 am", () => {
    const at = new Date("2026-11-03T16:45:20Z"); // 10:15:20 pm IST
    expect(pushNotBefore(at, IST, quiet).toISOString()).toBe("2026-11-04T01:30:00.000Z"); // 7:00 am IST
  });

  it("holds a push after midnight until 7 am the same morning", () => {
    const at = new Date("2026-11-03T20:00:00Z"); // 1:30 am IST, 4 Nov
    expect(pushNotBefore(at, IST, quiet).toISOString()).toBe("2026-11-04T01:30:00.000Z");
  });

  it("lets everything through at 7 am exactly, and when switched off", () => {
    const seven = new Date("2026-11-04T01:30:00Z");
    expect(pushNotBefore(seven, IST, quiet)).toEqual(seven);
    const late = new Date("2026-11-03T16:45:00Z");
    expect(pushNotBefore(late, IST, { ...quiet, enabled: false })).toEqual(late);
    expect(pushNotBefore(late, IST, { enabled: true, fromMinutes: 600, toMinutes: 600 })).toEqual(late);
  });

  it("handles a window within one day", () => {
    const lunch = { enabled: true, fromMinutes: 13 * 60, toMinutes: 14 * 60 };
    const at = new Date("2026-11-03T07:45:00Z"); // 1:15 pm IST
    expect(pushNotBefore(at, IST, lunch).toISOString()).toBe("2026-11-03T08:30:00.000Z"); // 2 pm
  });
});

describe("what the company allows", () => {
  it("pushes an event until the company unticks it", () => {
    expect(eventWanted(undefined, "leave_request", "push")).toBe(true);
    expect(eventWanted({}, "leave_request", "push")).toBe(true);
    expect(eventWanted({ "leave_request.push": false }, "leave_request", "push")).toBe(false);
    expect(eventWanted({ "leave_request.push": false }, "task_assigned", "push")).toBe(true);
  });

  it("never wants email until it is ticked", () => {
    expect(eventWanted({}, "leave_request", "email")).toBe(false);
  });

  it("reads the push switch: on by default, off when the company or the person's exception says so", () => {
    const none = { modules: {}, features: {}, userExceptions: {} };
    expect(isFeatureOn(none, "NOTIFICATIONS", "push")).toBe(true);
    expect(
      isFeatureOn({ ...none, features: { "NOTIFICATIONS.push": { enabled: false } } }, "NOTIFICATIONS", "push"),
    ).toBe(false);
    expect(
      isFeatureOn({ ...none, userExceptions: { "NOTIFICATIONS.push": false } }, "NOTIFICATIONS", "push"),
    ).toBe(false);
    // Not built: never on, whatever is saved.
    expect(
      isFeatureOn({ ...none, features: { "NOTIFICATIONS.email": { enabled: true } } }, "NOTIFICATIONS", "email"),
    ).toBe(false);
  });
});

// ------------------------------------------------------------------ sender

const db = vi.hoisted(() => ({
  claimed: [] as Array<{ id: string; notificationId: string; deviceId: string; attempts: number; createdAt: Date }>,
  notifications: [] as Array<Record<string, unknown>>,
  devices: [] as Array<Record<string, unknown>>,
  outboxUpdates: [] as Array<{ id: string; data: Record<string, unknown> }>,
  deviceUpdates: [] as Array<{ id: string; data: Record<string, unknown> }>,
}));

vi.mock("@/lib/db", () => {
  const client = {
    $queryRaw: async () => db.claimed,
    notification: { findMany: async () => db.notifications },
    pushDevice: {
      findMany: async () => db.devices,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        db.deviceUpdates.push({ id: where.id, data });
      },
    },
    pushOutbox: {
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        db.outboxUpdates.push({ id: where.id, data });
      },
    },
    $transaction: async (ops: Array<Promise<unknown>>) => Promise.all(ops),
  };
  return { getDb: () => client };
});

describe("the sender", () => {
  const now = new Date();
  const token = (n: number) => `ExponentPushToken[device${n}device${n}]`;

  beforeEach(() => {
    db.claimed = [];
    db.outboxUpdates = [];
    db.deviceUpdates = [];
    db.notifications = [
      { id: "n1", tenantId: "t1", userId: "u1", title: "Leave approved", body: null, href: "/leave" },
      { id: "n2", tenantId: "t1", userId: "u1", title: "New task", body: "Visit Sharma", href: "/tasks/1" },
    ];
    db.devices = [
      { id: "d1", tenantId: "t1", userId: "u1", token: token(1), disabledAt: null },
      // Signed in as someone else since n2 was queued.
      { id: "d2", tenantId: "t1", userId: "u2", token: token(2), disabledAt: null },
      { id: "d3", tenantId: "t1", userId: "u1", token: token(3), disabledAt: null },
    ];
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends what it claimed, records each answer, and never sends a notice to a phone that changed hands", async () => {
    db.claimed = [
      { id: "o1", notificationId: "n1", deviceId: "d1", attempts: 1, createdAt: now },
      { id: "o2", notificationId: "n2", deviceId: "d2", attempts: 1, createdAt: now },
      { id: "o3", notificationId: "n2", deviceId: "d3", attempts: 1, createdAt: now },
    ];
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const messages = JSON.parse(init.body) as Array<{ to: string }>;
      sent.push(...messages);
      return new Response(
        JSON.stringify({
          data: messages.map((m) =>
            m.to === token(3)
              ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } }
              : { status: "ok", id: `ticket-${m.to}` },
          ),
        }),
        { status: 200 },
      );
    });

    const { sendDue } = await import("@/lib/push/sender");
    const summary = await sendDue();

    expect(sent.map((m) => (m as { to: string }).to)).toEqual([token(1), token(3)]);
    expect(summary).toEqual({ claimed: 3, sent: 1, retrying: 0, failed: 2 });
    const byId = Object.fromEntries(db.outboxUpdates.map((u) => [u.id, u.data]));
    expect(byId.o1).toMatchObject({ status: "SENT", ticketId: `ticket-${token(1)}` });
    expect(byId.o2).toMatchObject({ status: "FAILED", error: "Phone now signed in as someone else" });
    expect(byId.o3).toMatchObject({ status: "FAILED", error: "DeviceNotRegistered" });
    expect(db.deviceUpdates).toEqual([{ id: "d3", data: { disabledAt: expect.any(Date) } }]);
  });

  it("tries again later when Expo can't be reached, and gives up after the last try", async () => {
    db.claimed = [
      { id: "o1", notificationId: "n1", deviceId: "d1", attempts: 1, createdAt: now },
      { id: "o3", notificationId: "n2", deviceId: "d3", attempts: MAX_ATTEMPTS, createdAt: now },
    ];
    vi.stubGlobal("fetch", async () => new Response("busy", { status: 503 }));

    const { sendDue } = await import("@/lib/push/sender");
    const summary = await sendDue();

    expect(summary).toEqual({ claimed: 2, sent: 0, retrying: 1, failed: 1 });
    const byId = Object.fromEntries(db.outboxUpdates.map((u) => [u.id, u.data]));
    expect(byId.o1).toMatchObject({ error: "Expo answered 503", nextAttemptAt: expect.any(Date) });
    expect(byId.o1.status).toBeUndefined();
    expect(byId.o3).toMatchObject({ status: "FAILED", error: "Expo answered 503" });
  });

  it("drops a notice too old to be worth a buzz", async () => {
    db.claimed = [
      { id: "o1", notificationId: "n1", deviceId: "d1", attempts: 1, createdAt: new Date(Date.now() - 25 * 3600_000) },
    ];
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { sendDue } = await import("@/lib/push/sender");
    await sendDue();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(db.outboxUpdates).toEqual([{ id: "o1", data: { status: "FAILED", error: "Too old to send" } }]);
  });
});
