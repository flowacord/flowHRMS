/**
 * Where an approver's overtime tile and notification lead (final review
 * I8): the admin Overtime page for someone with admin access, the Team
 * overtime section of their own Attendance page otherwise — a Team Leader
 * or an Employee heading a department has no admin area to open.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));

vi.mock("@/lib/auth/fixture", () => ({ devFixtureOffline: () => false }));
vi.mock("@/lib/authz/entitlements", () => ({ loadEntitlements: vi.fn(async () => ({})) }));
vi.mock("@/lib/authz/flags", () => ({ enabledModuleKeys: () => ["ATTENDANCE", "LEAVE"] }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({ actionRequestRecipient: { findMany: vi.fn(async () => h.rows) } }),
}));

import { loadActionTiles } from "@/lib/actions/service";
import { overtimeHref } from "@/lib/overtime/screens";

const REQ = "6f1c1a5e-0000-4000-8000-000000000001";

function row(kind: string, href: string, subjectId = REQ) {
  return {
    reason: "You can approve it.",
    snoozeCount: 0,
    snoozedUntil: null,
    createdAt: new Date("2026-12-05T14:00:00.000Z"),
    actionRequest: {
      id: `ar-${kind}`,
      kind,
      title: "t",
      body: "b",
      href,
      subjectId,
      status: "PENDING",
      createdAt: new Date("2026-12-05T14:00:00.000Z"),
    },
  };
}

const session = (permissions: string[]) =>
  ({
    user: { id: "u1" },
    tenant: { id: "t1", timezone: "Asia/Kolkata" },
    membership: { id: "m1", roleKey: "TEAM_LEADER" },
    permissions: new Set(permissions),
  }) as never;

beforeEach(() => {
  h.rows = [
    row("OVERTIME_REQUEST", `/admin/attendance/overtime?request=${REQ}`),
    row("LEAVE_REQUEST", "/admin/leave?request=x", "6f1c1a5e-0000-4000-8000-000000000002"),
  ];
});

describe("overtimeHref", () => {
  it("chooses the page by admin access", () => {
    expect(overtimeHref(REQ, true)).toBe(`/admin/attendance/overtime?request=${REQ}`);
    expect(overtimeHref(REQ, false)).toBe(`/attendance?overtime=${REQ}#team-overtime`);
  });
});

describe("loadActionTiles and overtime links", () => {
  it("keeps the admin page for someone with admin access", async () => {
    const tiles = await loadActionTiles(session(["admin.access"]), new Date("2026-12-05T15:00:00.000Z"));
    expect(tiles.find((t) => t.kind === "OVERTIME_REQUEST")?.href).toBe(`/admin/attendance/overtime?request=${REQ}`);
  });

  it("sends someone without admin access to Team overtime on their Attendance page", async () => {
    const tiles = await loadActionTiles(session([]), new Date("2026-12-05T15:00:00.000Z"));
    expect(tiles.find((t) => t.kind === "OVERTIME_REQUEST")?.href).toBe(`/attendance?overtime=${REQ}#team-overtime`);
    // Other kinds keep their stored link.
    expect(tiles.find((t) => t.kind === "LEAVE_REQUEST")?.href).toBe("/admin/leave?request=x");
  });
});

describe("notify.overtimeStarted links (I8)", () => {
  it("gives each approver their own link", async () => {
    vi.resetModules();
    const created: Array<Record<string, unknown>> = [];
    vi.doMock("@/lib/db", () => ({
      getDb: () => ({
        $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            notification: {
              create: async ({ data }: { data: Record<string, unknown> }) => {
                created.push(data);
                return { id: "n1", ...data };
              },
            },
          }),
      }),
    }));
    vi.doMock("@/lib/push/outbox", () => ({ queuePushes: async () => 0, sendSoon: () => {} }));
    const { notify } = await import("@/lib/notifications");
    await notify.overtimeStarted(
      "t1",
      [
        { userId: "u-lead", href: overtimeHref(REQ, false) },
        { userId: "u-hr", href: overtimeHref(REQ, true) },
      ],
      "Ravi",
      new Date("2026-12-05T15:00:00.000Z"),
      "Asia/Kolkata",
    );
    expect(created.find((n) => n.userId === "u-lead")?.href).toBe(`/attendance?overtime=${REQ}#team-overtime`);
    expect(created.find((n) => n.userId === "u-hr")?.href).toBe(`/admin/attendance/overtime?request=${REQ}`);
  });
});
