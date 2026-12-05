/**
 * Multi-company workspaces: listing, switching, joining a second company by
 * invitation — against the real database, inside the test companies demo-co
 * ("A") and sunrise-traders-sample ("B") only. Skips itself without a
 * database.
 *
 * 1. GET /api/v1/tenants lists exactly the caller's active companies and
 *    flags the active one; isOwner is the OWNER role only.
 * 2. POST /api/v1/tenants creates a second company — GATED (creates a real
 *    company; disposable database only).
 * 3. resolveApiAuth binds to the requested company only when the caller is
 *    an active member of it.
 * 4. Someone already registered, invited to a second company, must sign in
 *    to accept (their password is never set through the link); signed in,
 *    the invitation links the SAME account and leaves their first company
 *    untouched.
 *
 * Supabase is never called (the session and admin client are stand-ins),
 * and audit writes are captured instead of stored. People are the fixed
 * test pool; memberships and invitations made here are removed afterwards.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);
const ALLOW_COMPANY_CREATE = process.env.FLOWHRMS_TEST_ALLOW_COMPANY_CREATE === "1";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [], set: vi.fn() })),
}));
vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(async () => {}),
  recordSystemAuditEvent: vi.fn(async () => {}),
}));

const supa = vi.hoisted(() => ({
  sessionUser: null as null | { id: string; email: string; email_confirmed_at: string | null },
  adminCalls: [] as string[],
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: async () => ({ data: { user: supa.sessionUser }, error: null }),
      signInWithPassword: async () => ({ data: { user: null, session: null }, error: { message: "offline" } }),
    },
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  ADMIN_KEY_MISSING: "no key",
  supabaseAdminConfigured: () => true,
  getSupabaseAdmin: () => ({
    auth: {
      admin: {
        createUser: async () => {
          supa.adminCalls.push("createUser");
          return { data: { user: null }, error: { message: "Test stand-in: no accounts are created" } };
        },
        getUserById: async () => {
          supa.adminCalls.push("getUserById");
          return { data: { user: null }, error: { message: "User not found" } };
        },
        updateUserById: async () => {
          supa.adminCalls.push("updateUserById");
          return { data: { user: null }, error: { message: "Test stand-in: no passwords are set" } };
        },
      },
    },
  }),
}));

import { getDb } from "@/lib/db";
import { GET as listTenants, POST as createTenant } from "@/app/api/v1/tenants/route";
import { resolveApiAuth } from "@/lib/auth/api-auth";
import { acceptInviteAction } from "@/lib/invites/accept";
import { generateInviteToken, hashInviteToken } from "@/lib/invites/token";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import {
  TEST_COMPANY_A,
  TEST_COMPANY_B,
  TestRecords,
  bearer,
  ensureFixedPerson,
  loadTestCompany,
  throwawayEmail,
  type TestCompany,
  type TestPerson,
  uniqueTestMobile,
} from "./integration-fixtures";

const get = (url: string, who: TestPerson, tenantId?: string) =>
  new NextRequest(`http://localhost:3000${url}`, {
    headers: { Authorization: bearer(who), ...(tenantId ? { "x-tenant-id": tenantId } : {}) },
  });

describe.skipIf(!HAS_DB)("Multi-company workspaces (database)", () => {
  const records = new TestRecords();
  let A: TestCompany;
  let B: TestCompany;
  let multi: TestPerson; // ADMIN in A, EMPLOYEE in B
  let employee: TestPerson; // EMPLOYEE in A only
  let employeeB: TestPerson; // EMPLOYEE in B, invited to A in scenario 4
  const m: Record<string, string> = {};

  beforeAll(async () => {
    const db = getDb();
    A = await loadTestCompany(db, TEST_COMPANY_A);
    B = await loadTestCompany(db, TEST_COMPANY_B);
    multi = await ensureFixedPerson(db, "multi");
    employee = await ensureFixedPerson(db, "employee");
    employeeB = await ensureFixedPerson(db, "employee-b");
    m.multiA = await records.addMember(db, A, multi.id, "ADMIN");
    m.multiB = await records.addMember(db, B, multi.id, "EMPLOYEE");
    m.employee = await records.addMember(db, A, employee.id, "EMPLOYEE");
    m.employeeB = await records.addMember(db, B, employeeB.id, "EMPLOYEE");
  });

  beforeEach(() => {
    supa.sessionUser = null;
    supa.adminCalls.length = 0;
  });

  afterAll(async () => {
    await records.cleanup(getDb());
  });

  it("1. GET /api/v1/tenants lists exactly the caller's companies and flags the active one", async () => {
    const res = await listTenants(get("/api/v1/tenants", multi, B.id));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);

    const ids = (data.tenants as Array<{ id: string }>).map((t) => t.id).sort();
    expect(ids).toEqual([A.id, B.id].sort());
    const inA = data.tenants.find((t: { id: string }) => t.id === A.id);
    const inB = data.tenants.find((t: { id: string }) => t.id === B.id);
    expect(inA).toMatchObject({ isActive: false, isOwner: false, role: { key: "ADMIN" } });
    expect(inB).toMatchObject({ isActive: true, isOwner: false, role: { key: "EMPLOYEE" } });

    // Someone in one company sees only that one.
    const single = await (await listTenants(get("/api/v1/tenants", employee))).json();
    expect((single.tenants as Array<{ id: string }>).map((t) => t.id)).toEqual([A.id]);
  });

  it("3. resolveApiAuth binds to the requested company only for an active member", async () => {
    const ok = await resolveApiAuth(get("/api/v1/attendance/today", employee, A.id));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.tenant.id).toBe(A.id);
      expect(ok.user.id).toBe(employee.id);
      expect(ok.session.tenant.id).toBe(A.id);
      expect(ok.session.membership.id).toBe(m.employee);
      expect(ok.isOwner).toBe(false);
    }

    const denied = await resolveApiAuth(get("/api/v1/attendance/today", employee, B.id));
    expect(denied.ok || [denied.status, denied.code]).toEqual([403, "FORBIDDEN_TENANT_ACCESS"]);

    const malformed = await resolveApiAuth(get("/api/v1/attendance/today", employee, "not-a-company"));
    expect(malformed.ok || [malformed.status, malformed.code]).toEqual([400, "INVALID_TENANT_ID"]);
  });

  it("4. A registered person invited to a second company must sign in to accept, and keeps one account", async () => {
    const db = getDb();
    const membershipId = await records.addMember(db, A, employeeB.id, "EMPLOYEE", { status: "INVITED" });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: A.id,
        membershipId,
        tokenHash: hashInviteToken(token),
        sentToEmail: employeeB.email,
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    const input = {
      token,
      password: "ValidPass123!@#",
      consents: { employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key) },
    };

    // Not signed in: the link must not set a password on an account in use.
    const refused = await acceptInviteAction(input);
    expect(refused.ok).toBe(false);
    expect((refused as { error: string }).error).toMatch(/already exists.*sign in/i);
    expect(supa.adminCalls).not.toContain("updateUserById");
    expect((await db.tenantMembership.findUniqueOrThrow({ where: { id: membershipId } })).status).toBe("INVITED");
    expect((await db.employeeInvite.findUniqueOrThrow({ where: { id: invite.id } })).status).toBe("PENDING");

    // Signed in as that same account: linked, password untouched.
    supa.sessionUser = {
      id: employeeB.authUserId,
      email: employeeB.email,
      email_confirmed_at: new Date().toISOString(),
    };
    const accepted = await acceptInviteAction(input);
    expect(accepted.ok).toBe(true);
    expect(supa.adminCalls).toEqual([]);

    expect((await db.tenantMembership.findUniqueOrThrow({ where: { id: membershipId } })).status).toBe("ACTIVE");
    expect((await db.employeeInvite.findUniqueOrThrow({ where: { id: invite.id } })).status).toBe("ACCEPTED");
    expect(await db.user.count({ where: { email: { equals: employeeB.email, mode: "insensitive" } } })).toBe(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: employeeB.id } })).authUserId).toBe(employeeB.authUserId);
    // Their first company is untouched.
    expect((await db.tenantMembership.findUniqueOrThrow({ where: { id: m.employeeB } })).status).toBe("ACTIVE");
    const op = await db.identityProvisioningOperation.findFirst({ where: { inviteId: invite.id } });
    expect(op?.status).toBe("COMPLETED");

    // And they can now work in either, as the role each company gave them.
    for (const company of [A, B]) {
      const auth = await resolveApiAuth(get("/api/v1/attendance/today", employeeB, company.id));
      expect(auth.ok && auth.tenantId).toBe(company.id);
      expect(auth.ok && auth.role.key).toBe("EMPLOYEE");
    }
  });

  /**
   * GATED: POST /api/v1/tenants CREATES A REAL COMPANY. Never run against
   * production — only with FLOWHRMS_TEST_ALLOW_COMPANY_CREATE=1 on a
   * disposable database. The new company (and so its owner, whose consent
   * and audit rows refer to it) is left in place; only the membership this
   * test made in the test company is removed.
   */
  describe.skipIf(!ALLOW_COMPANY_CREATE)("creating a second company (disposable database only)", () => {
    it("2. POST /api/v1/tenants creates a second company with an OWNER membership and keeps the first", async () => {
      const db = getDb();
      const user = await db.user.create({
        data: { phone: uniqueTestMobile(), email: throwawayEmail("ws-owner"), displayName: "Multi Owner", status: "ACTIVE", authUserId: randomUUID() },
      });
      const firstId = await records.addMember(db, A, user.id, "EMPLOYEE");
      const companyName = `zz-it Expansion ${randomUUID().slice(0, 8)}`;

      const res = await createTenant(
        new NextRequest("http://localhost:3000/api/v1/tenants", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: bearer(user) },
          body: JSON.stringify({ companyName, industry: "Transportation", teamSize: "25", city: "Mumbai", state: "Maharashtra", dpdpConsent: true }),
        }),
      );
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.ok).toBe(true);

      const memberships = await db.tenantMembership.findMany({
        where: { userId: user.id, status: "ACTIVE" },
        include: { role: true, tenant: true },
      });
      expect(memberships).toHaveLength(2);
      expect(memberships.find((x) => x.id === firstId)?.role.key).toBe("EMPLOYEE");
      const created = memberships.find((x) => x.tenantId === data.tenant.id);
      expect(created?.role.key).toBe("OWNER");
      expect(created?.tenant.name).toBe(companyName);
    });
  });
});
