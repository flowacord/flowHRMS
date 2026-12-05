/**
 * Sign-up refusals and cross-company data isolation, against the real
 * database, as real signed-in members of the test companies: demo-co
 * ("company A") and sunrise-traders-sample ("company B"). Nothing else is
 * touched. Skips itself without a database.
 *
 * Covered:
 *  2. An existing address cannot silently create a second account or
 *     company through sign-up (409 EMAIL_EXISTS).
 *  3. A sign-up without the required fields is refused; protected routes
 *     refuse a caller with no credentials.
 *  5. A member of A cannot read B's data, whatever company id they send.
 *  6. Spoofed body ids, company headers and role values grant nothing.
 *  8. A failed write leaves no partial rows (transaction rollback).
 *  9. A real multi-company member gets the right role in each company.
 * 10-12. B's payslips, leave and invoices stay out of A's reach.
 *
 * Sign-up that really creates a company (and a Supabase account) is in
 * auth-signup-integration.test.ts, gated: it must never run against
 * production. Here, company provisioning and Supabase account creation are
 * replaced by stand-ins that fail loudly, so even a regression in the
 * refusals can't create anything. Request side effects (audit,
 * notifications, tiles) are captured, and every module is treated as on.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [], set: vi.fn() })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(async () => null) }));

const guard = vi.hoisted(() => ({ provisionCalls: 0, createUserCalls: 0 }));
// Sign-up must refuse BEFORE either of these; they fail loudly if reached.
vi.mock("@/lib/platform/provision", () => ({
  provisionTenant: vi.fn(async () => {
    guard.provisionCalls += 1;
    throw new Error("Test guard: sign-up tried to create a company.");
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  ADMIN_KEY_MISSING: "no key",
  supabaseAdminConfigured: () => true,
  getSupabaseAdmin: () => ({
    auth: {
      admin: {
        createUser: async () => {
          guard.createUserCalls += 1;
          throw new Error("Test guard: sign-up tried to create a Supabase account.");
        },
      },
    },
  }),
}));
vi.mock("@/lib/signup/owner-verification", () => ({ sendOwnerVerification: vi.fn(async () => {}) }));
vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(async () => {}),
  recordSystemAuditEvent: vi.fn(async () => {}),
}));
vi.mock("@/lib/notifications", () => ({
  notify: {
    leaveRequested: vi.fn(async () => {}),
    leaveDecision: vi.fn(async () => {}),
    taskAssigned: vi.fn(async () => {}),
    proofSubmitted: vi.fn(async () => {}),
    proofDecision: vi.fn(async () => {}),
  },
}));
vi.mock(import("@/lib/actions/raise"), async (original) => ({
  ...(await original()),
  raiseLeaveRequest: vi.fn(async () => {}),
  raiseTaskProof: vi.fn(async () => {}),
  clearActionRequest: vi.fn(async () => {}),
}));
vi.mock(import("@/lib/performance/award"), async (original) => ({
  ...(await original()),
  awardForLeaveApproval: vi.fn(async () => {}),
  awardForTaskCompletion: vi.fn(async () => {}),
}));
vi.mock("@/lib/authz/entitlements", async () => {
  const { MODULES } = await import("@/lib/catalog");
  return {
    loadEntitlements: vi.fn(async () => ({
      modules: Object.fromEntries(Object.keys(MODULES).map((k) => [k, true])),
      features: {},
      userExceptions: {},
    })),
  };
});

import { getDb } from "@/lib/db";
import { resolveApiAuth } from "@/lib/auth/api-auth";
import { POST as signUpRoute } from "@/app/api/v1/auth/sign-up/route";
import { GET as dashboardSummary } from "@/app/api/v1/dashboard/summary/route";
import { GET as listTasks, POST as createTask } from "@/app/api/v1/tasks/route";
import { GET as listPayslips } from "@/app/api/v1/payslips/route";
import { GET as downloadPayslip } from "@/app/api/v1/payslips/download/route";
import { GET as listLeave, PATCH as decideLeave } from "@/app/api/v1/leave/route";
import { GET as getInvoice } from "@/app/api/v1/billing/invoices/[invoiceId]/route";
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

function get(url: string, who: TestPerson | null, tenantId: string | null, extra: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000${url}`, {
    headers: {
      ...(who ? { Authorization: bearer(who) } : {}),
      ...(tenantId ? { "x-tenant-id": tenantId } : {}),
      ...extra,
    },
  });
}

function send(url: string, method: string, who: TestPerson | null, tenantId: string | null, body: unknown, extra: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(who ? { Authorization: bearer(who) } : {}),
      ...(tenantId ? { "x-tenant-id": tenantId } : {}),
      ...extra,
    },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!HAS_DB)("Sign-up refusals and tenant isolation (database)", () => {
  const records = new TestRecords();
  let A: TestCompany;
  let B: TestCompany;
  let approver: TestPerson; // ADMIN in A
  let employee: TestPerson; // EMPLOYEE in A
  let employeeB: TestPerson; // EMPLOYEE in B
  let multi: TestPerson; // ADMIN in A and EMPLOYEE in B
  const m: Record<string, string> = {};

  beforeAll(async () => {
    const db = getDb();
    A = await loadTestCompany(db, TEST_COMPANY_A);
    B = await loadTestCompany(db, TEST_COMPANY_B);
    approver = await ensureFixedPerson(db, "approver");
    employee = await ensureFixedPerson(db, "employee");
    employeeB = await ensureFixedPerson(db, "employee-b");
    multi = await ensureFixedPerson(db, "multi");
    m.approver = await records.addMember(db, A, approver.id, "ADMIN");
    m.employee = await records.addMember(db, A, employee.id, "EMPLOYEE");
    m.employeeB = await records.addMember(db, B, employeeB.id, "EMPLOYEE");
    m.multiA = await records.addMember(db, A, multi.id, "ADMIN");
    m.multiB = await records.addMember(db, B, multi.id, "EMPLOYEE");
  });

  afterAll(async () => {
    await records.cleanup(getDb());
  });

  it("2. An existing address cannot silently create a second account or company through sign-up", async () => {
    const db = getDb();
    const email = throwawayEmail("existing");
    const user = await db.user.create({
      data: { phone: uniqueTestMobile(), email, displayName: "IT existing", authUserId: randomUUID(), status: "ACTIVE" },
    });
    records.users.add(user.id);
    const companyName = `zz-it never created ${randomUUID().slice(0, 8)}`;

    const res = await signUpRoute(
      send("/api/v1/auth/sign-up", "POST", null, null, {
        companyName,
        fullName: "Someone Else",
        email: email.toUpperCase(),
        password: "AnotherPassword123!",
        dpdpConsent: true,
      }),
    );
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body).toMatchObject({ ok: false, code: "EMAIL_EXISTS" });
    expect(body.error).toMatch(/already registered/i);

    expect(guard.provisionCalls).toBe(0);
    expect(guard.createUserCalls).toBe(0);
    expect(await db.tenant.count({ where: { name: companyName } })).toBe(0);
    expect(await db.user.count({ where: { email: { equals: email, mode: "insensitive" } } })).toBe(1);
  });

  it("3. A sign-up without the required fields is refused, and protected routes refuse no credentials", async () => {
    const res = await signUpRoute(
      send("/api/v1/auth/sign-up", "POST", null, null, { companyName: "Incomplete Company", email: "" }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).ok).toBe(false);
    expect(guard.provisionCalls).toBe(0);

    const unauth = await dashboardSummary(get("/api/v1/dashboard/summary", null, A.id));
    expect(unauth.status).toBe(401);
    const forged = await dashboardSummary(get("/api/v1/dashboard/summary", null, A.id, { "x-user-id": approver.id, "x-user-email": approver.email }));
    expect(forged.status).toBe(401);
  });

  it("5. A member of A cannot read B's data, whatever company id they send", async () => {
    const own = await dashboardSummary(get("/api/v1/dashboard/summary", employee, A.id));
    expect(own.status).toBe(200);

    const dash = await dashboardSummary(get("/api/v1/dashboard/summary", employee, B.id));
    const body = await dash.json();
    expect(dash.status).toBe(403);
    expect(body).toMatchObject({ ok: false, code: "FORBIDDEN_TENANT_ACCESS" });
    expect(body.error).toMatch(/access denied/i);

    for (const route of [listTasks, listLeave, listPayslips]) {
      const res = await route(get("/api/v1/x", employee, B.id));
      expect(res.status).toBe(403);
    }
    // ?tenantId= is held to the same rule as the header.
    const byQuery = await dashboardSummary(get(`/api/v1/dashboard/summary?tenantId=${B.id}`, employee, null));
    expect(byQuery.status).toBe(403);
  });

  it("6. Spoofed body ids, company headers and role values grant nothing", async () => {
    const db = getDb();
    const title = `zz-it spoof ${randomUUID().slice(0, 8)}`;

    // An employee naming company B (where they are not a member).
    const intoB = await createTask(
      send("/api/v1/tasks", "POST", employee, B.id, { title, role: "Owner", tenantId: B.id }, {
        "x-user-id": approver.id,
        "x-role": "OWNER",
      }),
    );
    expect(intoB.status).toBe(403);
    expect((await intoB.json()).code).toBe("FORBIDDEN_TENANT_ACCESS");

    // The same employee in their own company, claiming to be an Owner: no tasks.manage.
    const asOwner = await createTask(
      send("/api/v1/tasks", "POST", employee, A.id, { title, role: "Owner" }, { "x-role": "OWNER" }),
    );
    expect(asOwner.status).toBe(403);

    // An approver in A naming B's company and B's person in the body.
    const crossAssign = await createTask(
      send("/api/v1/tasks", "POST", approver, A.id, { title, tenantId: B.id, assigneeId: m.employeeB }),
    );
    expect(crossAssign.status).toBe(404);

    expect(await db.task.count({ where: { title } })).toBe(0);
  });

  it("8. A failed write leaves no partial rows behind", async () => {
    const db = getDb();
    const reason = `zz-it rollback ${randomUUID()}`;
    await expect(
      db.$transaction(async (tx) => {
        await tx.leaveRequest.create({
          data: {
            tenantId: A.id,
            membershipId: m.employee,
            type: "FULL_DAY",
            startDate: new Date("2099-10-01T00:00:00.000Z"),
            endDate: new Date("2099-10-01T00:00:00.000Z"),
            reason,
          },
        });
        throw new Error("Simulated failure mid-write");
      }),
    ).rejects.toThrow("Simulated failure mid-write");
    expect(await db.leaveRequest.count({ where: { reason } })).toBe(0);
  });

  it("9. A real multi-company member gets the right role and data in each company, and nothing elsewhere", async () => {
    const inA = await resolveApiAuth(get("/api/v1/dashboard/summary", multi, A.id));
    expect(inA.ok).toBe(true);
    if (inA.ok) {
      expect(inA.tenantId).toBe(A.id);
      expect(inA.role.key).toBe("ADMIN");
      expect(inA.isOwner).toBe(false);
      expect(inA.session.membership.id).toBe(m.multiA);
    }
    expect((await dashboardSummary(get("/api/v1/dashboard/summary", multi, A.id))).status).toBe(200);

    const inB = await resolveApiAuth(get("/api/v1/dashboard/summary", multi, B.id));
    expect(inB.ok).toBe(true);
    if (inB.ok) {
      expect(inB.tenantId).toBe(B.id);
      expect(inB.role.key).toBe("EMPLOYEE");
      expect(inB.session.permissions.has("leave.approve")).toBe(false);
    }
    expect((await dashboardSummary(get("/api/v1/dashboard/summary", multi, B.id))).status).toBe(200);

    const elsewhere = await dashboardSummary(get("/api/v1/dashboard/summary", multi, randomUUID()));
    expect(elsewhere.status).toBe(403);
  });

  it("10. B's payslips stay out of A's reach", async () => {
    const db = getDb();
    const runId = await records.addPayrollRun(db, B, "APPROVED");
    const line = await db.payrollLine.create({
      data: { tenantId: B.id, runId, membershipId: m.employeeB, status: "READY", gross: 60000, net: 55000, deductionTotal: 5000 },
    });

    const dl = await downloadPayslip(get(`/api/v1/payslips/download?id=${line.id}`, employee, A.id));
    expect([403, 404]).toContain(dl.status);

    const list = await listPayslips(get("/api/v1/payslips", employee, A.id));
    expect(list.status).toBe(200);
    const data = (await list.json()).data as Array<{ id: string }>;
    expect(data.some((p) => p.id === line.id)).toBe(false);

    // In B, the same line is its owner's.
    const ownList = await listPayslips(get("/api/v1/payslips", employeeB, B.id));
    expect(((await ownList.json()).data as Array<{ id: string }>).some((p) => p.id === line.id)).toBe(true);
  });

  it("11. B's leave cannot be approved from A", async () => {
    const db = getDb();
    const leaveB = await db.leaveRequest.create({
      data: {
        tenantId: B.id,
        membershipId: m.employeeB,
        type: "FULL_DAY",
        startDate: new Date("2099-11-05T00:00:00.000Z"),
        endDate: new Date("2099-11-06T00:00:00.000Z"),
        reason: "zz-it family trip",
        status: "PENDING",
      },
    });
    const res = await decideLeave(send("/api/v1/leave", "PATCH", approver, A.id, { id: leaveB.id, status: "APPROVED", paid: true }));
    expect([403, 404]).toContain(res.status);
    const fresh = await db.leaveRequest.findUniqueOrThrow({ where: { id: leaveB.id } });
    expect(fresh.status).toBe("PENDING");
    expect(fresh.decidedById).toBeNull();
  });

  it("12. B's tax invoice cannot be opened from A, even by someone who manages billing in A", async () => {
    const db = getDb();
    const orderId = `order_zz_it_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    // An order with an invoice snapshot but no invoice NUMBER: issued invoices
    // can never be deleted (trigger), so the test never makes one.
    const payment = await db.billingPayment.create({
      data: {
        tenantId: B.id,
        tenantName: B.name,
        planId: randomUUID(),
        planKey: "zz-it",
        planName: "zz-it plan",
        cycle: "MONTHLY",
        months: 1,
        employees: 1,
        subtotalPaise: 100,
        totalPaise: 118,
        status: "PAID",
        razorpayOrderId: orderId,
        buyer: { name: "zz-it buyer" },
        invoice: { number: "ZZ-IT", buyer: { name: "zz-it buyer" }, lines: [] },
      },
    });
    records.billingPayments.add(payment.id);

    const call = (tenantId: string, id = payment.id) =>
      getInvoice(get(`/api/v1/billing/invoices/${id}`, approver, tenantId), { params: Promise.resolve({ invoiceId: id }) });

    expect((await call(A.id)).status).toBe(404);
    expect((await call(A.id, orderId)).status).toBe(404);
    expect((await call(B.id)).status).toBe(403);
  });
});
