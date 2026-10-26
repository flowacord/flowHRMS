/**
 * resolveApiAuth (lib/auth/api-auth.ts) — the gates every /api/v1 route
 * passes through, without a database.
 *
 * The lookups it makes are answered by a stand-in, so the gates that the
 * integration tests cannot safely reach in the shared test companies
 * (pausing a company, withdrawing consent) are proven here:
 *
 * - the NODE_ENV=test bearer is READ-ONLY: it resolves a user that already
 *   has a sign-in id and never writes one;
 * - an inactive user is refused (401), an unknown company id 400, a company
 *   the user has no active membership in 403;
 * - outstanding DPDP consent -> 403 CONSENT_REQUIRED, unless the route
 *   allows it (allowConsentPending);
 * - a paused company -> 403 WORKSPACE_PAUSED, unless allowPaused;
 * - `module` is checked as the web does: missing permission -> FORBIDDEN;
 * - isOwner is the OWNER role only; the web's session comes back too.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(async () => null) }));
// A bearer that isn't a linked test user falls through to Supabase: never
// reach the network from a unit test.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: new Error("offline") }) },
  }),
}));

// The stand-in only reads the few fields the lookups filter on.
type Where = { id?: string; authUserId?: string; userId?: string; tenantId?: string };
type FakeMembership = { userId: string; tenantId: string; status: string; tenant: { status: string } };

const state = vi.hoisted(() => ({
  users: [] as Array<{ id: string; authUserId: string | null; email: string; displayName: string; status: string; isPlatformAdmin: boolean }>,
  memberships: [] as FakeMembership[],
  outstanding: [] as string[],
  modulesOn: true,
  writes: [] as string[],
}));

vi.mock("@/lib/db", () => {
  const userFind = ({ where }: { where: Where }) =>
    state.users.find((u) =>
      where.id ? u.id === where.id : where.authUserId ? u.authUserId === where.authUserId : false,
    ) ?? null;
  const write = (name: string) =>
    vi.fn(async () => {
      state.writes.push(name);
      return { count: 0 };
    });
  return {
    getDb: () => ({
      user: {
        findUnique: vi.fn(async (args: { where: Where }) => userFind(args)),
        findFirst: vi.fn(async ({ where }: { where: { email: { equals: string } } }) =>
          state.users.find((u) => u.email.toLowerCase() === where.email.equals.toLowerCase()) ?? null,
        ),
        update: write("user.update"),
        updateMany: write("user.updateMany"),
        upsert: write("user.upsert"),
      },
      tenantMembership: {
        findFirst: vi.fn(async ({ where }: { where: Where }) =>
          state.memberships.find(
            (m) =>
              m.userId === where.userId &&
              m.status === "ACTIVE" &&
              m.tenant.status === "ACTIVE" &&
              (!where.tenantId || m.tenantId === where.tenantId),
          ) ?? null,
        ),
        update: write("tenantMembership.update"),
      },
    }),
  };
});

vi.mock("@/lib/consent/record", () => ({
  outstandingNotices: vi.fn(async () => state.outstanding),
}));
vi.mock("@/lib/authz/entitlements", () => ({
  loadEntitlements: vi.fn(async () => ({
    modules: state.modulesOn ? { PAYROLL: true, LEAVE: true, TASKS: true } : {},
    features: {},
    userExceptions: {},
  })),
}));

import { resolveApiAuth } from "@/lib/auth/api-auth";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const AUTH = "44444444-4444-4444-8444-444444444444";

function tenant(over: Record<string, unknown> = {}) {
  return {
    id: TENANT,
    slug: "test-co",
    name: "Test Co",
    timezone: "Asia/Kolkata",
    plan: "INTERNAL",
    trialEndsAt: null,
    paidUntil: null,
    selfSignup: false,
    ownerEmailVerifiedAt: null,
    status: "ACTIVE",
    ...over,
  };
}

function membership(roleKey: string, permissions: string[] = [], tenantOver: Record<string, unknown> = {}) {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    tenantId: TENANT,
    userId: USER,
    roleId: "66666666-6666-4666-8666-666666666666",
    status: "ACTIVE",
    employeeCode: null,
    branchId: null,
    shiftId: null,
    departmentId: null,
    designationId: null,
    canCheckInAtAnyBranch: false,
    tenant: tenant(tenantOver),
    role: { key: roleKey, name: roleKey, permissions: permissions.map((key) => ({ permission: { key } })) },
    user: null,
    branch: null,
    shift: null,
  };
}

const call = (headers: Record<string, string> = {}, options?: Parameters<typeof resolveApiAuth>[1]) =>
  resolveApiAuth(new NextRequest("http://localhost:3000/api/v1/x", { headers }), options);

const asUser = { Authorization: `Bearer test-token:${USER}` };

describe("resolveApiAuth gates (no database)", () => {
  beforeEach(() => {
    state.users = [
      { id: USER, authUserId: AUTH, email: "person@example.invalid", displayName: "Person", status: "ACTIVE", isPlatformAdmin: false },
    ];
    state.memberships = [membership("EMPLOYEE")];
    state.outstanding = [];
    state.modulesOn = true;
    state.writes = [];
  });

  it("resolves a linked user through the test bearer and returns the web's session", async () => {
    const auth = await call({ ...asUser, "x-tenant-id": TENANT });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.user.id).toBe(USER);
    expect(auth.tenantId).toBe(TENANT);
    expect(auth.session.membership.roleKey).toBe("EMPLOYEE");
    expect(auth.session.tenant.id).toBe(TENANT);
    expect(auth.session.source).toBe("supabase");
    expect(state.writes).toEqual([]);
  });

  it("never links an unlinked user through the test bearer (read-only)", async () => {
    state.users[0].authUserId = null;
    const byId = await call({ Authorization: `Bearer test-token:${USER}` });
    const byEmail = await call({ Authorization: "Bearer test-token:person@example.invalid" });
    for (const auth of [byId, byEmail]) {
      expect(auth.ok).toBe(false);
      if (!auth.ok) expect(auth.status).toBe(401);
    }
    expect(state.users[0].authUserId).toBeNull();
    expect(state.writes).toEqual([]);
  });

  it("refuses no credentials (401), an inactive user (401), a malformed company id (400), another company (403)", async () => {
    const none = await call();
    expect(none.ok || none.status).toBe(401);

    state.users[0].status = "SUSPENDED";
    const inactive = await call(asUser);
    expect(inactive.ok || inactive.code).toBe("USER_INACTIVE");
    state.users[0].status = "ACTIVE";

    const malformed = await call({ ...asUser, "x-tenant-id": "not-a-uuid" });
    expect(malformed.ok || [malformed.status, malformed.code]).toEqual([400, "INVALID_TENANT_ID"]);

    const foreign = await call({ ...asUser, "x-tenant-id": OTHER_TENANT });
    expect(foreign.ok || [foreign.status, foreign.code]).toEqual([403, "FORBIDDEN_TENANT_ACCESS"]);
  });

  it("refuses with CONSENT_REQUIRED while a notice is outstanding, unless the route allows it", async () => {
    state.outstanding = ["employee"];
    const refused = await call(asUser);
    expect(refused.ok || [refused.status, refused.code]).toEqual([403, "CONSENT_REQUIRED"]);
    const allowed = await call(asUser, { allowConsentPending: true });
    expect(allowed.ok).toBe(true);
  });

  it("refuses with WORKSPACE_PAUSED for a lapsed trial or paid period, unless the route allows it", async () => {
    state.memberships = [membership("EMPLOYEE", [], { plan: "TRIAL", trialEndsAt: new Date(Date.now() - 86_400_000) })];
    const trial = await call(asUser);
    expect(trial.ok || [trial.status, trial.code]).toEqual([403, "WORKSPACE_PAUSED"]);
    expect((await call(asUser, { allowPaused: true })).ok).toBe(true);

    state.memberships = [membership("EMPLOYEE", [], { plan: "PAID", paidUntil: new Date(Date.now() - 30 * 86_400_000) })];
    const lapsed = await call(asUser);
    expect(lapsed.ok || lapsed.code).toBe("WORKSPACE_PAUSED");

    // Still inside the trial: fine.
    state.memberships = [membership("EMPLOYEE", [], { plan: "TRIAL", trialEndsAt: new Date(Date.now() + 86_400_000) })];
    expect((await call(asUser)).ok).toBe(true);
  });

  it("checks a route's module and permission as the web does", async () => {
    const refused = await call(asUser, { module: "PAYROLL", requiredPermission: "payroll.view" });
    expect(refused.ok || [refused.status, refused.code]).toEqual([403, "FORBIDDEN"]);

    state.memberships = [membership("HR", ["payroll.view"])];
    expect((await call(asUser, { module: "PAYROLL", requiredPermission: "payroll.view" })).ok).toBe(true);

    state.modulesOn = false;
    const off = await call(asUser, { module: "PAYROLL", requiredPermission: "payroll.view" });
    expect(off.ok || [off.status, off.code]).toEqual([403, "MODULE_UNAVAILABLE"]);
  });

  it("treats only the OWNER role as owner; Super Admin gets just what its role grants", async () => {
    state.memberships = [membership("SUPER_ADMIN", ["employees.view"])];
    const superAdmin = await call(asUser, { module: "PAYROLL", requiredPermission: "payroll.view" });
    expect(superAdmin.ok || superAdmin.code).toBe("FORBIDDEN");
    const plain = await call(asUser);
    expect(plain.ok && plain.isOwner).toBe(false);

    state.memberships = [membership("OWNER", ["payroll.view"])];
    const owner = await call(asUser);
    expect(owner.ok && owner.isOwner).toBe(true);
  });
});
