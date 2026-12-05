/**
 * Number-change requests (spec 2026-12-05-mobile-number §6.1–§6.4, §6.7),
 * with the database replaced by an in-memory fake (no database is touched):
 * the policy table, one vote and tile per company, the audience, every
 * company approving, a rejection, the number taken meanwhile, leaving a
 * company, and requests nobody in the company may decide (Flowacord).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSession } from "@/lib/auth/types";

type Row = Record<string, unknown>;

interface Member {
  id: string;
  tenantId: string;
  userId: string;
  roleKey: string;
  status: string;
  reportingToId: string | null;
  departmentId: string | null;
}

interface Tile {
  tenantId: string;
  subjectType: string;
  subjectId: string;
  aboutMembershipId: string | null;
  title: string;
  body?: string;
  status: string;
  resolution?: string | null;
  recipients: Array<{ userId: string; reason: string }>;
}

interface State {
  tenants: Array<{ id: string; name: string }>;
  users: Array<{ id: string; displayName: string; phone: string | null; status: string }>;
  members: Member[];
  departments: Array<{ id: string; tenantId: string; headId: string | null; isActive: boolean }>;
  requests: Row[];
  votes: Row[];
  tiles: Tile[];
  invites: Row[];
  audits: Row[];
  allowances: string[];
}

const PERM_ROLES = new Set(["OWNER", "SUPER_ADMIN", "ADMIN", "HR", "MANAGER", "TEAM_LEADER"]);

const h = vi.hoisted(() => ({
  s: null as unknown as State,
  allowance: null as string | null,
  /** The second of two approvers pressing at once: the conditional write lands nothing. */
  raceLost: false,
  /** Someone takes the number between the check and the write. */
  takeOnUpdate: null as string | null,
  session: null as AppSession | null,
  ownSession: null as AppSession | null,
  ids: 0,
  /** Companies with the Employees module switched off. */
  employeesOff: new Set<string>(),
  /** Runs once when a request's lock is taken: what committed while we waited. */
  onLock: null as null | (() => void),
  savepoint: null as unknown,
  /** The shared rate limiter: allowed unless a test says otherwise. */
  limit: vi.fn(async (..._args: unknown[]) => ({ allowed: true, limit: 10, remaining: 9, resetAt: 0, retryAfter: 0 })),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/security/rate-limiter", () => ({ checkRateLimit: h.limit }));
vi.mock("@/lib/auth/fixture", () => ({ devFixtureOffline: () => false }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdmin: () => null }));
vi.mock("@/lib/notifications", () => ({ notify: { mobileChanged: vi.fn(async () => {}) } }));
vi.mock("@/lib/actions/service", () => ({
  raiseActionRequest: vi.fn(async (input: Row) => {
    h.s.tiles.push({
      tenantId: input.tenantId as string,
      subjectType: input.subjectType as string,
      subjectId: input.subjectId as string,
      aboutMembershipId: (input.aboutMembershipId as string) ?? null,
      title: input.title as string,
      body: input.body as string | undefined,
      status: "PENDING",
      recipients: input.recipients as Tile["recipients"],
    });
  }),
  resolveActionRequest: vi.fn(async () => {}),
}));
vi.mock("@/lib/authz/guard", () => ({
  requireSession: vi.fn(async () => {
    if (!h.session) throw new Error("no session");
    return h.session;
  }),
}));
vi.mock("@/lib/authz/entitlements", () => ({
  loadEntitlements: vi.fn(async (tenantId: string) => ({
    modules: { EMPLOYEES: !h.employeesOff.has(tenantId) },
    features: {},
    userExceptions: {},
  })),
}));
vi.mock("@/lib/auth/session", () => ({
  getAppSession: vi.fn(async () => h.session),
  getOwnSession: vi.fn(async () => h.ownSession ?? h.session),
}));

/* ------------------------------------------------------------------------
 * The fake database
 * --------------------------------------------------------------------- */

function cmp(have: unknown, want: unknown): boolean {
  if (want !== null && typeof want === "object" && !(want instanceof Date)) {
    const w = want as Row;
    if ("in" in w) return (w.in as unknown[]).includes(have);
    if ("not" in w) return have !== w.not;
    return true;
  }
  return have === want;
}

function memberMatches(m: Member, where: Row): boolean {
  for (const [key, want] of Object.entries(where)) {
    if (key === "role") {
      if (!PERM_ROLES.has(m.roleKey)) return false;
      continue;
    }
    if (!cmp((m as unknown as Row)[key], want)) return false;
  }
  return true;
}

function plainMatches(row: Row, where: Row): boolean {
  for (const [key, want] of Object.entries(where)) {
    if (key === "request") {
      const req = h.s.requests.find((r) => r.id === row.requestId)!;
      if (!plainMatches(req, want as Row)) return false;
      continue;
    }
    if (!cmp(row[key], want)) return false;
  }
  return true;
}

function memberRow(m: Member): Row {
  return { ...m, role: { key: m.roleKey } };
}

function voteRow(v: Row): Row {
  const req = h.s.requests.find((r) => r.id === v.requestId)!;
  const user = h.s.users.find((u) => u.id === req.userId)!;
  const tenant = h.s.tenants.find((t) => t.id === v.tenantId)!;
  return { ...v, tenant: { name: tenant.name }, request: { ...req, user: { displayName: user.displayName } } };
}

function updateAll(rows: Row[], where: Row, data: Row): { count: number } {
  let count = 0;
  for (const r of rows) {
    if (plainMatches(r, where)) {
      Object.assign(r, data);
      count++;
    }
  }
  return { count };
}

const db = {
  role: { findMany: async () => [] },
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    const saved = structuredClone(h.s);
    h.allowance = null;
    try {
      return await fn(db);
    } catch (error) {
      h.s = saved; // rolled back
      throw error;
    } finally {
      h.allowance = null;
    }
  },
  $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (!strings.join("?").includes("mobile_change_requests")) return [];
    if (h.onLock) {
      const run = h.onLock;
      h.onLock = null;
      run();
    }
    const req = h.s.requests.find((r) => r.id === values[0]);
    return req ? [{ status: req.status }] : [];
  },
  $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    if (sql.startsWith("ROLLBACK TO SAVEPOINT")) {
      h.s = h.savepoint as State;
      h.allowance = null;
      return 0;
    }
    if (sql.startsWith("SAVEPOINT")) {
      h.savepoint = structuredClone(h.s);
      return 0;
    }
    if (sql.includes("set_config")) {
      h.allowance = values[0] as string;
      h.s.allowances.push(values[0] as string);
    }
    return 1;
  },
  tenantMembership: {
    findFirst: async ({ where }: { where: Row }) => {
      const m = h.s.members.find((x) => memberMatches(x, where));
      return m ? memberRow(m) : null;
    },
    findMany: async ({ where }: { where: Row }) =>
      h.s.members.filter((x) => memberMatches(x, where)).map(memberRow),
  },
  department: {
    findMany: async ({ where }: { where: Row }) =>
      h.s.departments.filter((d) => d.tenantId === where.tenantId && d.isActive && d.headId),
    updateMany: async () => ({ count: 0 }),
  },
  user: {
    findUnique: async ({ where }: { where: { id: string } }) => h.s.users.find((u) => u.id === where.id) ?? null,
    findFirst: async ({ where }: { where: Row }) =>
      h.s.users.find((u) => plainMatches(u as unknown as Row, where)) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: { phone: string } }) => {
      const user = h.s.users.find((u) => u.id === where.id)!;
      if (data.phone !== user.phone && !h.allowance) throw new Error("mobile number is locked");
      if (h.takeOnUpdate) {
        const other = h.s.users.find((u) => u.id === h.takeOnUpdate)!;
        other.phone = data.phone;
      }
      if (h.s.users.some((u) => u.id !== user.id && u.phone === data.phone)) {
        throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      }
      user.phone = data.phone;
      return user;
    },
  },
  mobileChangeRequest: {
    findFirst: async ({ where }: { where: Row }) => h.s.requests.find((r) => plainMatches(r, where)) ?? null,
    create: async ({ data }: { data: Row }) => {
      const row = { id: `00000000-0000-4000-8000-${String(++h.ids).padStart(12, "0")}`, status: "PENDING", createdAt: new Date(), ...data };
      h.s.requests.push(row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => updateAll(h.s.requests, where, data),
  },
  mobileChangeVote: {
    create: async ({ data }: { data: Row }) => {
      const row = { id: `vote-${++h.ids}`, decision: "PENDING", decidedById: null, decidedAt: null, note: null, ...data };
      h.s.votes.push(row);
      return row;
    },
    findFirst: async ({ where }: { where: Row }) => {
      const v = h.s.votes.find((x) => plainMatches(x, where));
      return v ? voteRow(v) : null;
    },
    findMany: async ({ where }: { where: Row }) => h.s.votes.filter((x) => plainMatches(x, where)).map(voteRow),
    count: async ({ where }: { where: Row }) => h.s.votes.filter((x) => plainMatches(x, where)).length,
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      if (h.raceLost && "id" in where) return { count: 0 };
      return updateAll(h.s.votes, where, data);
    },
  },
  actionRequest: {
    findMany: async ({ where }: { where: Row }) =>
      h.s.tiles
        .filter((t) => plainMatches(t as unknown as Row, where))
        .map((t) => ({ ...t, _count: { recipients: t.recipients.length } })),
    updateMany: async ({ where, data }: { where: Row; data: Row }) =>
      updateAll(h.s.tiles as unknown as Row[], where, data),
  },
  actionRequestRecipient: {
    deleteMany: async ({ where }: { where: { tenantId: string; userId: string } }) => {
      for (const t of h.s.tiles) {
        if (t.tenantId === where.tenantId) t.recipients = t.recipients.filter((r) => r.userId !== where.userId);
      }
      return { count: 0 };
    },
  },
  employeeInvite: {
    updateMany: async ({ where, data }: { where: Row; data: Row }) => updateAll(h.s.invites, where, data),
  },
  auditEvent: {
    create: async ({ data }: { data: Row }) => {
      h.s.audits.push(data);
      return data;
    },
  },
};

vi.mock("@/lib/db", () => ({ getDb: () => db }));

import { MOBILE_CHANGE_TOO_MANY, mobileChangeRefusal } from "@/lib/users/mobile-change/policy";
import { raiseMobileChangeAction, decideMobileChangeAction } from "@/lib/users/mobile-change/actions";
import {
  cancelOpenMobileChangeFor,
  dropMobileChangeVotesFor,
  listPlatformMobileChangeItems,
} from "@/lib/users/mobile-change/service";
import { applyLeaving } from "@/lib/employees/leaving";
import { notify } from "@/lib/notifications";
import { raiseActionRequest } from "@/lib/actions/service";
import { ALREADY_DECIDED, MOBILE_CHANGE_OWN, MOBILE_CHANGE_RAISER } from "@/lib/authz/approvals";
import { OUTSIDE_TEAM } from "@/lib/authz/scope";

/* ------------------------------------------------------------------------
 * People
 * --------------------------------------------------------------------- */

const uuid = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const A = uuid(901);
const B = uuid(902);
const C = uuid(903);
const D = uuid(904);

const OLD = "+919876543210";
const NEW = "+919812345645";
const NEW_TYPED = "98123 45645";

const U = {
  person: uuid(1),
  ownerA: uuid(2),
  hrA: uuid(3),
  ownerB: uuid(4),
  managerA: uuid(5),
  otherManagerA: uuid(6),
  soleOwnerC: uuid(7),
  flowacord: uuid(8),
  someoneElse: uuid(9),
  adminD: uuid(10),
  hrD: uuid(11),
};

function member(id: string, tenantId: string, userId: string, roleKey: string, reportingToId: string | null = null): Member {
  return { id, tenantId, userId, roleKey, status: "ACTIVE", reportingToId, departmentId: null };
}

function seed(): State {
  return {
    tenants: [
      { id: A, name: "Brightway" },
      { id: B, name: "Northstar" },
      { id: C, name: "Solo Traders" },
      { id: D, name: "Lone Admin Co" },
    ],
    users: [
      { id: U.person, displayName: "Rudra Behera", phone: OLD, status: "ACTIVE" },
      { id: U.ownerA, displayName: "Asha Owner", phone: "+919800000002", status: "ACTIVE" },
      { id: U.hrA, displayName: "Hema HR", phone: "+919800000003", status: "ACTIVE" },
      { id: U.ownerB, displayName: "Bala Owner", phone: "+919800000004", status: "ACTIVE" },
      { id: U.managerA, displayName: "Mohan Manager", phone: "+919800000005", status: "ACTIVE" },
      { id: U.otherManagerA, displayName: "Neha Manager", phone: "+919800000006", status: "ACTIVE" },
      { id: U.soleOwnerC, displayName: "Sole Owner", phone: "+919800000007", status: "ACTIVE" },
      { id: U.flowacord, displayName: "Flowacord Admin", phone: "+919800000008", status: "ACTIVE" },
      { id: U.someoneElse, displayName: "Somebody Else", phone: "+919800000009", status: "ACTIVE" },
      { id: U.adminD, displayName: "Ajay Admin", phone: "+919800000010", status: "ACTIVE" },
      { id: U.hrD, displayName: "Hari HR", phone: "+919800000011", status: "ACTIVE" },
    ],
    members: [
      member("m-person-a", A, U.person, "EMPLOYEE", "m-manager-a"),
      member("m-owner-a", A, U.ownerA, "OWNER"),
      member("m-hr-a", A, U.hrA, "HR"),
      member("m-manager-a", A, U.managerA, "MANAGER"),
      member("m-other-manager-a", A, U.otherManagerA, "MANAGER"),
      member("m-person-b", B, U.person, "EMPLOYEE"),
      member("m-owner-b", B, U.ownerB, "OWNER"),
      member("m-owner-c", C, U.soleOwnerC, "OWNER"),
      member("m-admin-d", D, U.adminD, "ADMIN"),
      member("m-hr-d", D, U.hrD, "HR"),
    ],
    departments: [],
    requests: [],
    votes: [],
    tiles: [],
    invites: [
      { id: "inv-1", membershipId: "m-person-a", channel: "LINK", status: "PENDING", revokedAt: null },
      { id: "inv-2", membershipId: "m-hr-a", channel: "LINK", status: "PENDING", revokedAt: null },
      // An emailed invitation never carried the number: it stays.
      { id: "inv-3", membershipId: "m-person-a", channel: "EMAIL", status: "PENDING", revokedAt: null },
    ],
    audits: [],
    allowances: [],
  };
}

function sessionFor(userId: string, tenantId: string, opts: { platformAdmin?: boolean } = {}): AppSession {
  const m = h.s.members.find((x) => x.userId === userId && x.tenantId === tenantId);
  const user = h.s.users.find((u) => u.id === userId)!;
  const roleKey = m?.roleKey ?? "NONE";
  return {
    user: { id: userId, displayName: user.displayName, email: null, isPlatformAdmin: Boolean(opts.platformAdmin) },
    tenant: {
      id: tenantId,
      slug: "t",
      name: "T",
      timezone: "Asia/Kolkata",
      plan: "PAID",
      trialEndsAt: null,
      selfSignup: false,
      ownerEmailVerifiedAt: null,
      paidUntil: null,
    },
    membership: { id: m?.id ?? "none", roleKey, roleName: roleKey, employeeCode: null },
    permissions: new Set(PERM_ROLES.has(roleKey) ? ["employees.mobile_change.approve"] : []) as AppSession["permissions"],
    source: "supabase",
  };
}

function as(userId: string, tenantId: string, opts: { platformAdmin?: boolean } = {}): void {
  h.session = sessionFor(userId, tenantId, opts);
  h.ownSession = null;
}

const phoneOf = (id: string) => h.s.users.find((u) => u.id === id)!.phone;
const onlyRequest = () => {
  expect(h.s.requests).toHaveLength(1);
  return h.s.requests[0]!;
};
const voteIn = (tenantId: string) => h.s.votes.find((v) => v.tenantId === tenantId)!;
const tileIn = (tenantId: string) => h.s.tiles.find((t) => t.tenantId === tenantId);

async function raise(by: string, tenantId: string, target = U.person, newPhone = NEW_TYPED) {
  as(by, tenantId);
  return raiseMobileChangeAction({ targetUserId: target, newPhone, reason: "Lost my old SIM card" });
}

async function decide(by: string, tenantId: string, requestId: string, decision: "APPROVED" | "REJECTED", note?: string) {
  as(by, tenantId);
  return decideMobileChangeAction({ requestId, tenantId, decision, note });
}

beforeEach(() => {
  h.s = seed();
  h.allowance = null;
  h.raceLost = false;
  h.takeOnUpdate = null;
  h.session = null;
  h.ownSession = null;
  h.employeesOff = new Set();
  h.onLock = null;
  vi.clearAllMocks();
});

/* ------------------------------------------------------------------------
 * Policy
 * --------------------------------------------------------------------- */

describe("mobileChangeRefusal", () => {
  const base = {
    actorUserId: "u1",
    targetUserId: "u1",
    actorRoleKey: "EMPLOYEE",
    targetRoleKey: "EMPLOYEE",
    actorInReportingLine: false,
    hasOpenRequest: false,
    newPhone: "9812345645",
    currentPhone: OLD,
    newPhoneTaken: false,
  };
  it.each([
    ["the person themselves", {}, null],
    ["an HR on their behalf", { actorUserId: "u2", actorRoleKey: "HR" }, null],
    ["an Owner on their behalf", { actorUserId: "u2", actorRoleKey: "OWNER" }, null],
    ["a Manager in their line", { actorUserId: "u2", actorRoleKey: "MANAGER", actorInReportingLine: true }, null],
    ["a Team Leader in their line", { actorUserId: "u2", actorRoleKey: "TEAM_LEADER", actorInReportingLine: true }, null],
    ["an Admin for another Admin", { actorUserId: "u2", actorRoleKey: "ADMIN", targetRoleKey: "ADMIN" }, null],
    ["an HR for an Admin (not above them)", { actorUserId: "u2", actorRoleKey: "HR", targetRoleKey: "ADMIN" }, "You can't request a change for this person."],
    ["a Team Leader for a Manager in their line", { actorUserId: "u2", actorRoleKey: "TEAM_LEADER", targetRoleKey: "MANAGER", actorInReportingLine: true }, "You can't request a change for this person."],
    ["an Admin raising for themselves", { actorRoleKey: "ADMIN", targetRoleKey: "ADMIN" }, null],
    ["a Manager outside their line", { actorUserId: "u2", actorRoleKey: "MANAGER" }, "You can't request a change for this person."],
    ["a colleague", { actorUserId: "u2", actorRoleKey: "EMPLOYEE", actorInReportingLine: true }, "You can't request a change for this person."],
    ["a Viewer", { actorUserId: "u2", actorRoleKey: "VIEWER", actorInReportingLine: true }, "You can't request a change for this person."],
    ["not a mobile", { newPhone: "12345" }, "That isn't a valid Indian mobile number."],
    ["a foreign number", { newPhone: "+15551234567" }, "That isn't a valid Indian mobile number."],
    ["their own number", { newPhone: "+91 98765 43210" }, "That is already this person's number."],
    ["a request already open", { hasOpenRequest: true }, "There is already a request waiting for this person."],
    ["someone else's number", { newPhoneTaken: true }, "This number is already in use."],
  ] as const)("%s", (_label, change, expected) => {
    expect(mobileChangeRefusal({ ...base, ...change })).toBe(expected);
  });
});

/* ------------------------------------------------------------------------
 * Raising
 * --------------------------------------------------------------------- */

describe("raising a change", () => {
  it("raise by the person creates one vote and tile per company", async () => {
    const result = await raise(U.person, A);
    expect(result.ok).toBe(true);
    const request = onlyRequest();
    expect(result).toEqual({ ok: true, requestId: request.id });
    expect(request).toMatchObject({ userId: U.person, oldPhone: OLD, newPhone: NEW, status: "PENDING", requestedById: U.person, reason: "Lost my old SIM card" });

    expect(h.s.votes.map((v) => v.tenantId).sort()).toEqual([A, B].sort());
    expect(raiseActionRequest).toHaveBeenCalledTimes(2);
    expect(tileIn(A)).toMatchObject({ subjectType: "mobile_change", subjectId: request.id, aboutMembershipId: "m-person-a" });
    expect(tileIn(B)).toMatchObject({ subjectType: "mobile_change", subjectId: request.id, aboutMembershipId: "m-person-b" });
    expect(vi.mocked(raiseActionRequest).mock.calls[0]![0]).toMatchObject({ kind: "MOBILE_CHANGE", actorUserId: U.person });

    // Masked only, everywhere but the request row itself.
    const requested = h.s.audits.filter((a) => a.action === "user.mobile_change_requested");
    expect(requested.map((a) => a.tenantId).sort()).toEqual([A, B].sort());
    expect(requested[0]!.metadata).toMatchObject({ oldPhone: "+91 XXXXXXXX10", newPhone: "+91 XXXXXXXX45", requestId: request.id });
    const shown = JSON.stringify([h.s.tiles.map((t) => [t.title, t.body]), requested]);
    expect(shown).not.toContain("9812345645");
    expect(shown).not.toContain("9876543210");
  });

  it("the raiser and the person are never in the audience", async () => {
    // A Manager (who holds the permission) has their number changed by HR.
    const result = await raise(U.hrA, A, U.managerA);
    expect(result.ok).toBe(true);
    const audience = tileIn(A)!.recipients.map((r) => r.userId);
    expect(audience).not.toContain(U.managerA);
    expect(audience).not.toContain(U.hrA);
    expect(audience).toContain(U.ownerA);

    const requestId = onlyRequest().id as string;
    expect(await decide(U.managerA, A, requestId, "APPROVED")).toEqual({ ok: false, error: MOBILE_CHANGE_OWN });
    expect(await decide(U.hrA, A, requestId, "APPROVED")).toEqual({ ok: false, error: MOBILE_CHANGE_RAISER });
    expect(voteIn(A).decision).toBe("PENDING");
  });

  it("asks a Manager only for people in their reporting line", async () => {
    await raise(U.person, A);
    const audience = tileIn(A)!.recipients.map((r) => r.userId);
    expect(audience).toContain(U.managerA);
    expect(audience).not.toContain(U.otherManagerA);

    const requestId = onlyRequest().id as string;
    expect(await decide(U.otherManagerA, A, requestId, "APPROVED")).toEqual({ ok: false, error: OUTSIDE_TEAM });
    expect(await decide(U.managerA, A, requestId, "APPROVED")).toEqual({ ok: true, final: false });
  });

  it("refuses a second open request, a taken number and a short reason", async () => {
    expect((await raise(U.person, A)).ok).toBe(true);
    expect(await raise(U.person, A, U.person, "9812345600")).toEqual({ ok: false, error: "There is already a request waiting for this person." });

    h.s = seed();
    expect(await raise(U.person, A, U.person, "+91 98000 00009")).toEqual({ ok: false, error: "This number is already in use." });

    as(U.person, A);
    const short = await raiseMobileChangeAction({ targetUserId: U.person, newPhone: NEW_TYPED, reason: "  sim " });
    expect(short.ok).toBe(false);
    expect(h.s.requests).toHaveLength(0);
  });

  it("limits raising to 10 an hour per person asking, before anything is looked up", async () => {
    expect((await raise(U.person, A)).ok).toBe(true);
    expect(h.limit).toHaveBeenCalledWith(expect.anything(), {
      action: "mobile-change:raise",
      identifier: U.person,
      maxRequests: 10,
      windowSeconds: 3600,
    });

    h.s = seed();
    h.limit.mockResolvedValueOnce({ allowed: false, limit: 10, remaining: 0, resetAt: 0, retryAfter: 900 });
    expect(await raise(U.person, A)).toEqual({ ok: false, error: MOBILE_CHANGE_TOO_MANY });
    expect(h.s.requests).toHaveLength(0);
  });

  it("refuses someone who is not above the person", async () => {
    expect(await raise(U.otherManagerA, A)).toEqual({ ok: false, error: "You can't request a change for this person." });
    expect(h.s.requests).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------
 * Deciding
 * --------------------------------------------------------------------- */

describe("deciding a change", () => {
  async function raised(): Promise<string> {
    await raise(U.person, A);
    return onlyRequest().id as string;
  }

  it("waits for every company", async () => {
    const id = await raised();
    expect(await decide(U.ownerA, A, id, "APPROVED")).toEqual({ ok: true, final: false });
    expect(phoneOf(U.person)).toBe(OLD);
    expect(onlyRequest().status).toBe("PENDING");
    expect(voteIn(A).decision).toBe("APPROVED");
    expect(voteIn(B).decision).toBe("PENDING");
    expect(tileIn(A)!.status).toBe("RESOLVED");
    expect(tileIn(B)!.status).toBe("PENDING");
    expect(notify.mobileChanged).not.toHaveBeenCalled();
  });

  it("approves when all companies approve", async () => {
    const id = await raised();
    await decide(U.ownerA, A, id, "APPROVED");
    expect(await decide(U.ownerB, B, id, "APPROVED")).toEqual({ ok: true, final: true });

    expect(phoneOf(U.person)).toBe(NEW);
    expect(h.s.allowances).toEqual([`request:${id}`]);
    expect(onlyRequest()).toMatchObject({ status: "APPROVED", decidedById: U.ownerB });
    expect(h.s.tiles.every((t) => t.status === "RESOLVED")).toBe(true);
    // The old WhatsApp invitation link is withdrawn; nobody else's, and not
    // an emailed invitation (it never carried the number).
    expect(h.s.invites.find((i) => i.id === "inv-1")!.status).toBe("REVOKED");
    expect(h.s.invites.find((i) => i.id === "inv-2")!.status).toBe("PENDING");
    expect(h.s.invites.find((i) => i.id === "inv-3")!.status).toBe("PENDING");

    const changed = h.s.audits.filter((a) => a.action === "user.mobile_changed");
    expect(changed.map((a) => a.tenantId).sort()).toEqual([A, B].sort());
    expect(changed[0]).toMatchObject({
      entityType: "user",
      entityId: U.person,
      actorUserId: U.ownerB,
      before: { phone: OLD },
      after: { phone: NEW },
      metadata: { reason: "Lost my old SIM card", requestedBy: U.person, decidedBy: U.ownerB, requestId: id },
    });
    expect(notify.mobileChanged).toHaveBeenCalledTimes(1);
    const [, tenants, userId, phone] = vi.mocked(notify.mobileChanged).mock.calls[0]!;
    expect([...tenants].sort()).toEqual([A, B].sort());
    expect(userId).toBe(U.person);
    expect(phone).toBe(NEW);
  });

  it("the first decision in a company wins", async () => {
    const id = await raised();
    h.raceLost = true; // another approver's write landed first
    expect(await decide(U.ownerA, A, id, "APPROVED")).toEqual({ ok: false, error: ALREADY_DECIDED });
    h.raceLost = false;
    await decide(U.hrA, A, id, "APPROVED");
    expect(await decide(U.ownerA, A, id, "APPROVED")).toEqual({ ok: false, error: ALREADY_DECIDED });
  });

  it("any rejection rejects and cancels the rest", async () => {
    const id = await raised();
    expect(await decide(U.ownerB, B, id, "REJECTED")).toEqual({
      ok: false,
      error: "Write a short note so they know why it was rejected.",
    });
    expect(await decide(U.ownerB, B, id, "REJECTED", "Not their number")).toEqual({ ok: true, final: true });

    expect(onlyRequest()).toMatchObject({ status: "REJECTED", decisionNote: "Not their number", decidedById: U.ownerB });
    expect(voteIn(B).decision).toBe("REJECTED");
    expect(voteIn(A).decision).toBe("CANCELLED");
    expect(tileIn(A)!.status).toBe("RESOLVED");
    expect(tileIn(B)!.status).toBe("RESOLVED");
    expect(phoneOf(U.person)).toBe(OLD);
    expect(await decide(U.ownerA, A, id, "APPROVED")).toEqual({ ok: false, error: ALREADY_DECIDED });
  });

  it("refuses at approval if the number was taken meanwhile", async () => {
    const id = await raised();
    await decide(U.ownerA, A, id, "APPROVED");
    h.s.users.find((u) => u.id === U.someoneElse)!.phone = NEW;

    expect(await decide(U.ownerB, B, id, "APPROVED")).toEqual({ ok: false, error: "This number is already in use." });
    expect(phoneOf(U.person)).toBe(OLD);
    expect(voteIn(B).decision).toBe("PENDING");
    expect(onlyRequest().status).toBe("PENDING");
    expect(notify.mobileChanged).not.toHaveBeenCalled();
  });

  it("refuses when the number is taken between the check and the write", async () => {
    const id = await raised();
    await decide(U.ownerA, A, id, "APPROVED");
    h.takeOnUpdate = U.someoneElse;

    expect(await decide(U.ownerB, B, id, "APPROVED")).toEqual({ ok: false, error: "This number is already in use." });
    expect(phoneOf(U.person)).toBe(OLD);
    expect(voteIn(B).decision).toBe("PENDING");
  });
});

/* ------------------------------------------------------------------------
 * Leaving
 * --------------------------------------------------------------------- */

describe("leaving a company", () => {
  it("leaving a company drops its vote", async () => {
    await raise(U.person, A);
    const id = onlyRequest().id as string;

    await applyLeaving(db as never, {
      tenantId: B,
      membershipId: "m-person-b",
      userId: U.person,
      status: "DEACTIVATED",
      headOf: [],
    });
    expect(voteIn(B).decision).toBe("CANCELLED");
    expect(tileIn(B)!.status).toBe("RESOLVED");
    expect(onlyRequest().status).toBe("PENDING");
    expect(phoneOf(U.person)).toBe(OLD);

    // The company left is no longer waited for.
    expect(await decide(U.ownerA, A, id, "APPROVED")).toEqual({ ok: true, final: true });
    expect(phoneOf(U.person)).toBe(NEW);
  });

  it("changes the number when the only company still waiting is the one left", async () => {
    await raise(U.person, A);
    const id = onlyRequest().id as string;
    await decide(U.ownerA, A, id, "APPROVED");

    await dropMobileChangeVotesFor(U.person, B, db as never);
    expect(phoneOf(U.person)).toBe(NEW);
    expect(onlyRequest().status).toBe("APPROVED");
    expect(h.s.audits.find((a) => a.action === "user.mobile_changed")).toMatchObject({ tenantId: A, actorType: "SYSTEM" });
    expect(vi.mocked(notify.mobileChanged).mock.calls[0]![1]).toEqual([A]);
  });

  it("cancels the request when they leave every company", async () => {
    await raise(U.person, A);
    await dropMobileChangeVotesFor(U.person, A, db as never);
    await dropMobileChangeVotesFor(U.person, B, db as never);
    expect(onlyRequest().status).toBe("CANCELLED");
    expect(phoneOf(U.person)).toBe(OLD);
  });

  it("cancels the request when the account is being closed", async () => {
    await raise(U.person, A);
    await decide(U.ownerA, A, onlyRequest().id as string, "APPROVED");
    h.s.users.find((u) => u.id === U.person)!.status = "DELETED";
    await dropMobileChangeVotesFor(U.person, B, db as never);
    expect(onlyRequest().status).toBe("CANCELLED");
    expect(phoneOf(U.person)).toBe(OLD);
  });

  it("leaves a request alone that was approved while leaving waited for the lock", async () => {
    await raise(U.person, A);
    const id = onlyRequest().id as string;
    // A final approval commits between leaving reading the request and locking it.
    h.onLock = () => {
      h.s.requests[0]!.status = "APPROVED";
      for (const v of h.s.votes) v.decision = "APPROVED";
      h.s.users.find((u) => u.id === U.person)!.phone = NEW;
    };
    await dropMobileChangeVotesFor(U.person, B, db as never);
    expect(onlyRequest()).toMatchObject({ id, status: "APPROVED" });
    expect(voteIn(B).decision).toBe("APPROVED");
    expect(h.s.allowances).toEqual([]);
    expect(notify.mobileChanged).not.toHaveBeenCalled();
    expect(h.s.audits.filter((a) => a.action === "user.mobile_changed")).toHaveLength(0);
  });

  it("leaves a request alone that was rejected while leaving waited for the lock", async () => {
    await raise(U.person, A);
    h.onLock = () => {
      h.s.requests[0]!.status = "REJECTED";
      voteIn(A).decision = "REJECTED";
      voteIn(B).decision = "CANCELLED";
    };
    await dropMobileChangeVotesFor(U.person, B, db as never);
    expect(onlyRequest().status).toBe("REJECTED");
    expect(voteIn(A).decision).toBe("REJECTED");
    expect(h.s.audits.filter((a) => a.action === "user.mobile_change_cancelled")).toHaveLength(0);
  });

  it("cancels, audited, when the number is taken as leaving changes it, and the leaving goes on", async () => {
    await raise(U.person, A);
    await decide(U.ownerA, A, onlyRequest().id as string, "APPROVED");
    h.takeOnUpdate = U.someoneElse;

    await applyLeaving(db as never, { tenantId: B, membershipId: "m-person-b", userId: U.person, status: "DEACTIVATED", headOf: [] });
    expect(onlyRequest()).toMatchObject({ status: "CANCELLED", decisionNote: "The new number is no longer available." });
    expect(phoneOf(U.person)).toBe(OLD);
    expect(voteIn(B).decision).toBe("CANCELLED");
    expect(notify.mobileChanged).not.toHaveBeenCalled();
    const cancelled = h.s.audits.filter((a) => a.action === "user.mobile_change_cancelled");
    expect(cancelled.map((a) => a.tenantId).sort()).toEqual([A, B].sort());
    expect(cancelled[0]!.metadata).toMatchObject({ reason: "The new number is no longer available." });
  });

  it("a suspension keeps the vote", async () => {
    await raise(U.person, A);
    await applyLeaving(db as never, { tenantId: B, membershipId: "m-person-b", userId: U.person, status: "SUSPENDED", headOf: [] });
    expect(voteIn(B).decision).toBe("PENDING");
  });
});

/* ------------------------------------------------------------------------
 * Flowacord
 * --------------------------------------------------------------------- */

describe("cancelOpenMobileChangeFor (closing an account)", () => {
  it("cancels a pending request, its votes and tiles, and records it", async () => {
    await raise(U.person, A);
    await cancelOpenMobileChangeFor(U.person, db as never, "The account was closed.");
    expect(onlyRequest()).toMatchObject({ status: "CANCELLED", decisionNote: "The account was closed." });
    expect(voteIn(A).decision).toBe("CANCELLED");
    expect(voteIn(B).decision).toBe("CANCELLED");
    expect(tileIn(A)!.status).toBe("RESOLVED");
    expect(h.s.audits.filter((a) => a.action === "user.mobile_change_cancelled")).toHaveLength(2);
    expect(phoneOf(U.person)).toBe(OLD);
  });

  it("does nothing once the request is already decided, or when there is none", async () => {
    await cancelOpenMobileChangeFor(U.person, db as never, "The account was closed.");
    expect(h.s.requests).toHaveLength(0);

    await raise(U.person, A);
    h.s.requests[0]!.status = "APPROVED";
    await cancelOpenMobileChangeFor(U.person, db as never, "The account was closed.");
    expect(onlyRequest().status).toBe("APPROVED");
    expect(h.s.audits.some((a) => a.action === "user.mobile_change_cancelled")).toBe(false);
  });
});

describe("requests nobody in the company may decide", () => {
  it("sole owner's request goes to Flowacord", async () => {
    const result = await raise(U.soleOwnerC, C, U.soleOwnerC);
    expect(result.ok).toBe(true);
    const id = onlyRequest().id as string;
    expect(raiseActionRequest).not.toHaveBeenCalled();
    expect(voteIn(C).tenantId).toBe(C);

    const items = await listPlatformMobileChangeItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ requestId: id, tenantId: C, tenantName: "Solo Traders", oldPhone: "+91 XXXXXXXX07", newPhone: "+91 XXXXXXXX45" });

    // The owner can't decide their own; someone who isn't a platform admin can't either.
    expect(await decide(U.soleOwnerC, C, id, "APPROVED")).toEqual({ ok: false, error: MOBILE_CHANGE_OWN });
    as(U.someoneElse, A);
    expect(await decideMobileChangeAction({ requestId: id, tenantId: C, decision: "APPROVED" })).toEqual({
      ok: false,
      error: "You can't decide this request.",
    });

    // A Flowacord platform admin, from their own session (no company of C's).
    as(U.flowacord, A, { platformAdmin: true });
    expect(await decideMobileChangeAction({ requestId: id, tenantId: C, decision: "APPROVED" })).toEqual({ ok: true, final: true });
    expect(phoneOf(U.soleOwnerC)).toBe(NEW);
    expect(h.s.audits.find((a) => a.action === "user.mobile_changed")).toMatchObject({ tenantId: C, actorType: "PLATFORM", actorUserId: U.flowacord });
    expect(await listPlatformMobileChangeItems()).toHaveLength(0);
  });

  it("a lone Admin's request goes to Flowacord: HR is not above them", async () => {
    await raise(U.adminD, D, U.adminD);
    expect(raiseActionRequest).not.toHaveBeenCalled();
    expect((await listPlatformMobileChangeItems()).map((i) => i.tenantId)).toEqual([D]);
    expect(await decide(U.hrD, D, onlyRequest().id as string, "APPROVED")).toMatchObject({ ok: false });
  });

  it("a platform admin can't decide what the company can", async () => {
    await raise(U.person, A);
    const id = onlyRequest().id as string;
    as(U.flowacord, C, { platformAdmin: true });
    expect(await decideMobileChangeAction({ requestId: id, tenantId: A, decision: "APPROVED" })).toEqual({
      ok: false,
      error: "This request is waiting for the company to decide.",
    });
    expect(await listPlatformMobileChangeItems()).toHaveLength(0);
  });

  it("becomes a Flowacord item when the company's last approver leaves", async () => {
    await raise(U.person, A);
    h.s.members.find((m) => m.id === "m-owner-b")!.status = "DEACTIVATED";
    expect((await listPlatformMobileChangeItems()).map((i) => i.tenantId)).toEqual([B]);
  });

  it("becomes a Flowacord item when the approver loses the permission, though their tile row remains", async () => {
    await raise(U.person, A);
    expect(tileIn(B)!.recipients.map((r) => r.userId)).toEqual([U.ownerB]);
    h.s.members.find((m) => m.id === "m-owner-b")!.roleKey = "EMPLOYEE";
    expect((await listPlatformMobileChangeItems()).map((i) => i.tenantId)).toEqual([B]);

    const id = onlyRequest().id as string;
    as(U.flowacord, C, { platformAdmin: true });
    expect(await decideMobileChangeAction({ requestId: id, tenantId: B, decision: "APPROVED" })).toEqual({ ok: true, final: false });
    expect(voteIn(B).decision).toBe("APPROVED");
  });

  it("becomes a Flowacord item when the company switches the Employees module off", async () => {
    await raise(U.person, A);
    const id = onlyRequest().id as string;
    h.employeesOff.add(B);
    expect((await listPlatformMobileChangeItems()).map((i) => i.tenantId)).toEqual([B]);
    // Nobody in the company decides it from a hidden tile...
    expect(await decide(U.ownerB, B, id, "APPROVED")).toEqual({ ok: false, error: "You can't decide this request." });
    // ...Flowacord does.
    as(U.flowacord, C, { platformAdmin: true });
    expect(await decideMobileChangeAction({ requestId: id, tenantId: B, decision: "APPROVED" })).toEqual({ ok: true, final: false });
  });

});

/* ------------------------------------------------------------------------
 * The notice itself
 * --------------------------------------------------------------------- */

describe("the notice to the person", () => {
  it("reads 'Your mobile number was changed to +91 XXXXXXXX45'", async () => {
    const actual = await vi.importActual<typeof import("@/lib/notifications")>("@/lib/notifications");
    const created: Row[] = [];
    const tx = {
      notification: {
        create: async ({ data }: { data: Row }) => {
          created.push(data);
          return { id: "n1", createdAt: new Date(), ...data };
        },
      },
      pushDevice: { findMany: async () => [] },
    };
    await actual.notify.mobileChanged(tx as never, [A, B], U.person, NEW);
    expect(created.map((c) => c.tenantId)).toEqual([A, B]);
    expect(created[0]!.title).toBe("Your mobile number was changed to +91 XXXXXXXX45");
    expect(JSON.stringify(created)).not.toContain("9812345645");
  });
});
