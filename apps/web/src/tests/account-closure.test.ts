/**
 * Account deletion in two steps (lib/privacy/account-closure.ts):
 *
 * - closeAccount: status DELETED with closedAt, every membership ended and
 *   route tracking off, push tokens gone, the request answered, the
 *   Supabase sign-in banned — and refused while the plan has a STOP.
 * - purgeClosedAccounts: only accounts closed 86+ days ago (so, run twice a
 *   week, each is gone within the published 90 days); the
 *   sign-in deleted first (if that fails, nothing is erased); personal rows
 *   and ALL route tracking deleted; the login anonymised and marked purged;
 *   consent records, data requests and work records never touched; a
 *   deleted company's year-old security logs removed. Dry run changes nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonSnapshot } from "@/lib/privacy/deletion-plan";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ op: string; args: unknown }>,
  raw: [] as string[],
  snapshot: null as unknown,
  users: [] as Array<{ id: string }>,
  openRequests: [] as Array<{ id: string; type: string; details: string }>,
  memberships: [] as Array<{ id: string; tenantId: string; status: string }>,
  banError: null as null | { message: string },
  deleteError: null as null | { message: string },
  bans: [] as Array<{ id: string; attrs: unknown }>,
  deleted: [] as string[],
  mails: [] as Array<{ to: string; subject: string }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/privacy/snapshot", () => ({ readPersonSnapshot: vi.fn(async () => h.snapshot) }));
vi.mock("@/lib/employees/leaving", () => ({
  applyLeaving: vi.fn(async (_tx: unknown, input: unknown) => {
    h.calls.push({ op: "applyLeaving", args: input });
    return { departmentsLeftWithoutHead: [] };
  }),
  endSessions: vi.fn(async () => {}),
}));
vi.mock("@/lib/storage/remove", () => ({
  removeStoredFile: vi.fn(async (path: string) => {
    h.calls.push({ op: "removeStoredFile", args: path });
    return "deleted";
  }),
}));
vi.mock("@/lib/email/send", () => ({
  emailConfigured: () => true,
  sendMail: vi.fn(async (m: { to: string; subject: string }) => {
    h.mails.push({ to: m.to, subject: m.subject });
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => ({
    auth: {
      admin: {
        updateUserById: vi.fn(async (id: string, attrs: unknown) => {
          h.bans.push({ id, attrs });
          return { error: h.banError };
        }),
        deleteUser: vi.fn(async (id: string) => {
          if (!h.deleteError) h.deleted.push(id);
          return { error: h.deleteError };
        }),
      },
    },
  }),
}));

/** A database that records every write; reads answer from `h`. */
function fakeDb() {
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, method: string) => async (args: unknown) => {
          h.calls.push({ op: `${name}.${method}`, args });
          if (name === "user" && method === "findMany") return h.users;
          if (name === "user" && method === "findUnique") return { email: "asha@example.com", phone: "+919800000000" };
          if (name === "user" && method === "updateMany") return { count: 1 };
          if (name === "tenantMembership" && method === "findMany") return h.memberships;
          if (name === "dataRequest" && method === "findMany") return h.openRequests;
          if (method === "findMany") return [];
          if (method.endsWith("Many")) return { count: 0 };
          return {};
        },
      },
    );
  const db: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_t, prop: string) => {
        if (prop === "$transaction") return async (fn: (tx: unknown) => unknown) => fn(db);
        if (prop === "$executeRaw" || prop === "$queryRaw") {
          return async (strings: TemplateStringsArray) => {
            h.raw.push(strings.join("?"));
            return prop === "$executeRaw" ? 3 : [{ n: BigInt(3) }];
          };
        }
        return model(prop);
      },
    },
  );
  return db;
}

const db = fakeDb();
vi.mock("@/lib/db", () => ({ getDb: () => db }));

import { closeAccount, purgeClosedAccounts } from "@/lib/privacy/account-closure";
import { ERASE_FROM_DAYS, purgeDueAt } from "@/lib/privacy/retention";

const T = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-06T10:00:00Z");
const actor = { userId: "admin-1", displayName: "Platform admin" };

function snap(over: Partial<PersonSnapshot["user"]> = {}, roleKey = "EMPLOYEE", otherActiveOwners = 1): PersonSnapshot {
  return {
    user: {
      id: "user-1",
      displayName: "Asha Rao",
      hasEmail: true,
      hasPhone: true,
      authUserId: "auth-1",
      status: "ACTIVE",
      isPlatformAdmin: false,
      closedAt: null,
      purgedAt: null,
      ...over,
    },
    authUserExists: true,
    memberships: [
      {
        id: M,
        tenantId: T,
        tenantName: "Sunrise Traders",
        roleKey,
        status: "ACTIVE",
        otherActiveOwners,
        profile: { photoPath: "p", bloodGroup: "B+", fieldVehicleKey: null },
        counts: { routePoints: 5, routeDays: 1, attendance: 3 },
        files: [
          { kind: "profile photo", bucket: "company-media", path: `${T}/photos/me.jpg`, recordId: M, verified: true },
          { kind: "document", bucket: "employee-documents", path: `${T}/${M}/id.pdf`, recordId: "d1", verified: true },
        ],
      },
    ],
    personal: { pushDevices: 1 },
    retained: { consentRecords: 2 },
    openDeletionRequests: 1,
  };
}

const ops = () => h.calls.map((c) => c.op);

beforeEach(() => {
  h.calls = [];
  h.raw = [];
  h.bans = [];
  h.deleted = [];
  h.mails = [];
  h.banError = null;
  h.deleteError = null;
  h.users = [];
  h.memberships = [{ id: M, tenantId: T, status: "ACTIVE" }];
  h.openRequests = [{ id: "req-1", type: "ERASURE", details: "Account deletion requested" }];
  h.snapshot = snap();
});

describe("closing an account", () => {
  it("blocks sign-in for good, ends every membership, deletes push tokens, answers the request", async () => {
    const result = await closeAccount({ userId: "user-1", requestId: "req-1", actor, now: NOW });
    expect(result).toMatchObject({ ok: true, alreadyClosed: false, signInBlocked: true });
    if (result.ok) expect(result.purgeAfter).toEqual(purgeDueAt(NOW));

    const close = h.calls.find((c) => c.op === "user.updateMany");
    expect(close?.args).toEqual({
      where: { id: "user-1", status: { not: "DELETED" } },
      data: { status: "DELETED", closedAt: NOW },
    });
    expect(h.calls.find((c) => c.op === "applyLeaving")?.args).toMatchObject({ membershipId: M, status: "DEACTIVATED" });
    expect(h.calls.find((c) => c.op === "tenantMembership.update")?.args).toEqual({
      where: { id: M },
      data: { status: "DEACTIVATED", routeTracking: false },
    });
    expect(ops()).toContain("pushDevice.deleteMany");
    expect(h.calls.find((c) => c.op === "dataRequest.update")?.args).toMatchObject({
      where: { id: "req-1" },
      data: { status: "RESOLVED" },
    });
    expect(h.bans).toEqual([{ id: "auth-1", attrs: { ban_duration: "876000h" } }]);
    expect(h.mails).toEqual([{ to: "asha@example.com", subject: "Your FlowHRMS account has been closed" }]);
  });

  it("keeps everything else for now: nothing is deleted at closing except push tokens", async () => {
    await closeAccount({ userId: "user-1", requestId: "req-1", actor, now: NOW });
    const deletes = ops().filter((o) => o.endsWith(".deleteMany") || o.endsWith(".delete"));
    expect(deletes).toEqual(["pushDevice.deleteMany"]);
    expect(h.deleted).toEqual([]);
    expect(ops()).not.toContain("removeStoredFile");
  });

  it("refuses the only owner of a company, and changes nothing", async () => {
    h.snapshot = snap({}, "OWNER", 0);
    const result = await closeAccount({ userId: "user-1", requestId: "req-1", actor, now: NOW });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stops?.join(" ")).toMatch(/Only active owner/);
    expect(ops()).not.toContain("user.updateMany");
    expect(h.bans).toEqual([]);
  });

  it("an account already closed: only blocks the sign-in again", async () => {
    h.snapshot = snap({ status: "DELETED", closedAt: new Date("2026-10-01T00:00:00Z") });
    const result = await closeAccount({ userId: "user-1", requestId: "req-1", actor, now: NOW });
    expect(result).toMatchObject({ ok: true, alreadyClosed: true, signInBlocked: true });
    expect(ops()).not.toContain("user.updateMany");
    expect(h.bans).toHaveLength(1);
  });

  it("says so when Supabase could not block the sign-in (the app still refuses the account)", async () => {
    h.banError = { message: "network down" };
    const result = await closeAccount({ userId: "user-1", requestId: "req-1", actor, now: NOW });
    expect(result).toMatchObject({ ok: true, signInBlocked: false });
    expect(ops()).toContain("user.updateMany");
  });
});

describe("the scheduled purge", () => {
  const closedLongAgo = new Date(NOW.getTime() - (ERASE_FROM_DAYS + 1) * 86_400_000);

  it("asks only for accounts closed 86+ days ago (gone by day 90 with a twice-weekly run) and not yet purged", async () => {
    await purgeClosedAccounts({ now: NOW, db: db as never });
    const query = h.calls.find((c) => c.op === "user.findMany")?.args as { where: Record<string, unknown> };
    expect(query.where).toEqual({
      status: "DELETED",
      purgedAt: null,
      closedAt: { not: null, lte: new Date(NOW.getTime() - ERASE_FROM_DAYS * 86_400_000) },
    });
  });

  it("erases a due account: sign-in, personal rows, all route tracking, profile photo; anonymises the login", async () => {
    h.users = [{ id: "user-1" }];
    h.snapshot = snap({ status: "DELETED", closedAt: closedLongAgo });
    const report = await purgeClosedAccounts({ now: NOW, db: db as never });

    expect(report).toMatchObject({ due: 1, purged: 1, failed: 0, filesDeleted: 1 });
    expect(h.deleted).toEqual(["auth-1"]);
    for (const op of [
      "pushDevice.deleteMany",
      "notification.deleteMany",
      "userFeatureException.deleteMany",
      "emailVerification.deleteMany",
      "identityProvisioningOperation.deleteMany",
      "signupVerification.deleteMany",
      "routePoint.deleteMany",
      "routeStep.deleteMany",
      "routeSignal.deleteMany",
      "routeDay.deleteMany",
    ]) {
      expect(ops()).toContain(op);
    }
    // Only the profile photo; the document is a work record and stays.
    expect(h.calls.filter((c) => c.op === "removeStoredFile").map((c) => c.args)).toEqual([`${T}/photos/me.jpg`]);
    expect(h.calls.find((c) => c.op === "user.update")?.args).toMatchObject({
      where: { id: "user-1" },
      data: { displayName: "Deleted user", email: null, phone: null, authUserId: null, purgedAt: NOW },
    });
    // Evidence and work records are never touched.
    for (const kept of ["consentRecord", "dataRequest", "attendanceRecord", "payrollLine", "employeeDocument"]) {
      expect(ops().some((o) => o.startsWith(`${kept}.`))).toBe(false);
    }
    expect(ops()).not.toContain("auditEvent.deleteMany");
  });

  it("if the sign-in can't be deleted, erases nothing and tries again next run", async () => {
    h.users = [{ id: "user-1" }];
    h.snapshot = snap({ status: "DELETED", closedAt: closedLongAgo });
    h.deleteError = { message: "Service unavailable" };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const report = await purgeClosedAccounts({ now: NOW, db: db as never });
    expect(report).toMatchObject({ due: 1, purged: 0, failed: 1 });
    expect(ops()).not.toContain("user.update");
    expect(ops()).not.toContain("routePoint.deleteMany");
  });

  it("removes a deleted company's security logs only once they are a year old", async () => {
    const report = await purgeClosedAccounts({ now: NOW, db: db as never });
    expect(h.raw.join("\n")).toMatch(/DELETE FROM audit_events\s+WHERE "tenantId" IS NULL AND metadata \? 'closedCompany' AND "createdAt" < \?/);
    expect(report.closedCompanyAuditEventsRemoved).toBe(3);
  });

  it("dry run: counts, changes nothing", async () => {
    h.users = [{ id: "user-1" }];
    const report = await purgeClosedAccounts({ now: NOW, db: db as never, dryRun: true });
    expect(report).toMatchObject({ dryRun: true, due: 1, purged: 0, closedCompanyAuditEventsRemoved: 3 });
    expect(ops().filter((o) => !o.endsWith(".findMany"))).toEqual([]);
    expect(h.deleted).toEqual([]);
    expect(h.raw.join("\n")).not.toMatch(/DELETE/);
  });
});
