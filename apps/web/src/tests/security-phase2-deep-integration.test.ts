/**
 * Security deep negative tests (Phase 2) — every refusal is made by a REAL
 * signed-in member of company A, and is checked against the database: the
 * target row in company B (or the forbidden row in A) is unchanged.
 *
 * Company A is the test company demo-co, company B the test company
 * sunrise-traders-sample; nothing else is touched. The people are the fixed
 * test pool (integration-fixtures.ts); their memberships, leave, tasks and
 * payroll rows are made here and removed afterwards. Request-bound side
 * effects (audit, notifications, action tiles, points) are captured, not
 * stored, and every module is treated as switched on so a refusal can only
 * come from tenancy, permission or team scope. Skips itself without a
 * database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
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
import { PATCH as decideLeave } from "@/app/api/v1/leave/route";
import { GET as listPayslips } from "@/app/api/v1/payslips/route";
import { GET as downloadPayslip } from "@/app/api/v1/payslips/download/route";
import { GET as exportPayroll } from "@/app/api/v1/payroll/export/route";
import { GET as listEmployees } from "@/app/api/v1/employees/route";
import { PATCH as updateTask } from "@/app/api/v1/tasks/route";
import {
  TEST_COMPANY_A,
  TEST_COMPANY_B,
  TestRecords,
  bearer,
  ensureFixedPerson,
  loadTestCompany,
  roleHolds,
  type TestCompany,
  type TestPerson,
} from "./integration-fixtures";

const OWN_LEAVE = "You can't decide your own leave. Another approver has to.";
const ALREADY_DECIDED = "Already decided. Open the activity log to see who decided.";
const OUTSIDE_TEAM = "That person isn't in your team.";

function request(
  url: string,
  who: TestPerson,
  tenantId: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  return new NextRequest(`http://localhost:3000${url}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: bearer(who),
      "x-tenant-id": tenantId,
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

describe.skipIf(!HAS_DB)("Phase 2 deep negative tests with database state assertions", () => {
  const records = new TestRecords();
  let A: TestCompany;
  let B: TestCompany;
  /** Company A: an Admin (company-wide approver), a Manager with no team, an employee. */
  let approver: TestPerson;
  let manager: TestPerson;
  let employee: TestPerson;
  /** Company B: an employee. */
  let employeeB: TestPerson;
  const m: Record<string, string> = {};

  beforeAll(async () => {
    const db = getDb();
    A = await loadTestCompany(db, TEST_COMPANY_A);
    B = await loadTestCompany(db, TEST_COMPANY_B);
    approver = await ensureFixedPerson(db, "approver");
    manager = await ensureFixedPerson(db, "manager");
    employee = await ensureFixedPerson(db, "employee");
    employeeB = await ensureFixedPerson(db, "employee-b");
    m.approver = await records.addMember(db, A, approver.id, "ADMIN");
    m.manager = await records.addMember(db, A, manager.id, "MANAGER");
    m.employee = await records.addMember(db, A, employee.id, "EMPLOYEE");
    m.employeeB = await records.addMember(db, B, employeeB.id, "EMPLOYEE");
  });

  afterAll(async () => {
    await records.cleanup(getDb());
  });

  const leave = (tenantId: string, membershipId: string, status: "PENDING" | "APPROVED" = "PENDING") =>
    getDb().leaveRequest.create({
      data: {
        tenantId,
        membershipId,
        type: "FULL_DAY",
        startDate: new Date("2099-11-02T00:00:00.000Z"),
        endDate: new Date("2099-11-03T00:00:00.000Z"),
        status,
        reason: "zz-it original reason",
      },
    });

  const snapshot = (id: string) => getDb().leaveRequest.findUniqueOrThrow({ where: { id } });

  it("1. A company-A approver cannot decide company B's leave; B's row is unchanged", async () => {
    const db = getDb();
    expect(await roleHolds(db, A.roles.ADMIN, "leave.approve")).toBe(true);
    const leaveB = await leave(B.id, m.employeeB);
    const before = await snapshot(leaveB.id);

    // Acting in A with B's leave id: not found in A.
    const inA = await decideLeave(
      request("/api/v1/leave", approver, A.id, { method: "PATCH", body: { id: leaveB.id, status: "APPROVED", paid: true } }),
    );
    expect(inA.status).toBe(404);
    // Claiming to act in B: not a member there.
    const inB = await decideLeave(
      request("/api/v1/leave", approver, B.id, { method: "PATCH", body: { id: leaveB.id, status: "APPROVED", paid: true } }),
    );
    expect(inB.status).toBe(403);
    expect((await inB.json()).code).toBe("FORBIDDEN_TENANT_ACCESS");

    expect(await snapshot(leaveB.id)).toEqual(before);

    // The same approver CAN decide in their own company (the refusal above is tenancy, not a broken login).
    const own = await leave(A.id, m.employee);
    const ok = await decideLeave(
      request("/api/v1/leave", approver, A.id, {
        method: "PATCH",
        body: { id: own.id, status: "REJECTED", reason: "zz-it control" },
      }),
    );
    expect(ok.status).toBe(200);
    const decided = await snapshot(own.id);
    expect(decided.status).toBe("REJECTED");
    expect(decided.decidedById).toBe(m.approver);
  });

  it("2. Nobody but the Owner approves their own leave", async () => {
    const mine = await leave(A.id, m.approver);
    const before = await snapshot(mine.id);
    const res = await decideLeave(
      request("/api/v1/leave", approver, A.id, { method: "PATCH", body: { id: mine.id, status: "APPROVED", paid: true } }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(OWN_LEAVE);
    expect(await snapshot(mine.id)).toEqual(before);
  });

  it("3. A leave that is no longer open cannot be decided again", async () => {
    const done = await leave(A.id, m.employee, "APPROVED");
    const before = await snapshot(done.id);
    const res = await decideLeave(
      request("/api/v1/leave", approver, A.id, {
        method: "PATCH",
        body: { id: done.id, status: "REJECTED", reason: "Changed my mind" },
      }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(ALREADY_DECIDED);
    expect(await snapshot(done.id)).toEqual(before);
  });

  it("4. An employee without leave.approve cannot decide a colleague's leave", async () => {
    expect(await roleHolds(getDb(), A.roles.EMPLOYEE, "leave.approve")).toBe(false);
    const colleagues = await leave(A.id, m.manager);
    const before = await snapshot(colleagues.id);
    const res = await decideLeave(
      request("/api/v1/leave", employee, A.id, { method: "PATCH", body: { id: colleagues.id, status: "APPROVED", paid: true } }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("FORBIDDEN");
    expect(await snapshot(colleagues.id)).toEqual(before);
  });

  it("5. Company B's payslip is never served to company A, and is unchanged", async () => {
    const db = getDb();
    const runId = await records.addPayrollRun(db, B, "APPROVED");
    const line = await db.payrollLine.create({
      data: { tenantId: B.id, runId, membershipId: m.employeeB, gross: 85000, net: 75000, deductionTotal: 10000, status: "READY" },
    });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    for (const who of [employee, approver]) {
      const dl = await downloadPayslip(request(`/api/v1/payslips/download?id=${line.id}`, who, A.id));
      expect(dl.status).toBe(404);
      const detail = await listPayslips(request(`/api/v1/payslips?id=${line.id}`, who, A.id));
      expect(detail.status).toBe(404);
      const list = await listPayslips(request("/api/v1/payslips", who, A.id));
      expect(list.status).toBe(200);
      expect(((await list.json()).data as Array<{ id: string }>).some((p) => p.id === line.id)).toBe(false);
    }
    // Naming B's membership from A is refused too.
    const named = await listPayslips(request(`/api/v1/payslips?membershipId=${m.employeeB}`, employee, A.id));
    expect(named.status).toBe(403);

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(Number(after.net)).toBe(75000);
    expect(after.status).toBe("READY");
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());

    // Its owner, in B, does get it.
    const ownerDl = await downloadPayslip(request(`/api/v1/payslips/download?id=${line.id}`, employeeB, B.id));
    expect(ownerDl.status).toBe(200);
  });

  it("6. An employee cannot export the payroll register", async () => {
    expect(await roleHolds(getDb(), A.roles.EMPLOYEE, "payroll.view")).toBe(false);
    const res = await exportPayroll(request("/api/v1/payroll/export?period=2099-01", employee, A.id));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("FORBIDDEN");
    expect(String(body.error ?? "")).not.toMatch(/Employee Code/);
    // Nor another company's, by naming it.
    const foreign = await exportPayroll(request("/api/v1/payroll/export?period=2099-01", employee, B.id));
    expect(foreign.status).toBe(403);
    expect((await foreign.json()).code).toBe("FORBIDDEN_TENANT_ACCESS");
  });

  it("7. Forged role / user headers change nothing: an employee still sees only themselves, and their role is unchanged", async () => {
    const db = getDb();
    const before = await db.tenantMembership.findUniqueOrThrow({ where: { id: m.employee }, include: { role: true } });
    expect(before.role.key).toBe("EMPLOYEE");

    const res = await listEmployees(
      request("/api/v1/employees", employee, A.id, {
        headers: { "x-role": "OWNER", "x-user-id": approver.id, "x-user-email": approver.email },
      }),
    );
    expect(res.status).toBe(200);
    const rows = (await res.json()).data as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual([m.employee]);

    const after = await db.tenantMembership.findUniqueOrThrow({ where: { id: m.employee }, include: { role: true } });
    expect(after.role.key).toBe("EMPLOYEE");
    expect(after.roleId).toBe(before.roleId);
  });

  it("8. Task proof review is refused to a non-manager and to a Manager outside the team; the proof stays waiting", async () => {
    const db = getDb();
    expect(await roleHolds(db, A.roles.EMPLOYEE, "tasks.manage")).toBe(false);
    expect(await roleHolds(db, A.roles.MANAGER, "tasks.manage")).toBe(true);

    const awaitingReview = async (assignee: string) => {
      const task = await db.task.create({
        data: {
          tenantId: A.id,
          createdById: m.approver,
          assigneeId: assignee,
          title: "zz-it proof review",
          status: "SUBMITTED_FOR_REVIEW",
        },
      });
      const proof = await db.taskProof.create({
        data: { tenantId: A.id, taskId: task.id, submittedById: assignee, note: "zz-it proof" },
      });
      return { taskId: task.id, proofId: proof.id };
    };
    const state = async (t: { taskId: string; proofId: string }) => ({
      task: (await db.task.findUniqueOrThrow({ where: { id: t.taskId } })).status,
      proof: (await db.taskProof.findUniqueOrThrow({ where: { id: t.proofId } })).decision,
    });

    // An employee reviewing a colleague's (the Manager's) proof.
    const managers = await awaitingReview(m.manager);
    const byEmployee = await updateTask(
      request("/api/v1/tasks", employee, A.id, { method: "PATCH", body: { id: managers.taskId, decision: "APPROVED" } }),
    );
    expect(byEmployee.status).toBe(403);
    expect(await state(managers)).toEqual({ task: "SUBMITTED_FOR_REVIEW", proof: "PENDING" });

    // A Manager reviewing someone who isn't in their team.
    const employees = await awaitingReview(m.employee);
    const byManager = await updateTask(
      request("/api/v1/tasks", manager, A.id, { method: "PATCH", body: { id: employees.taskId, decision: "APPROVED" } }),
    );
    expect(byManager.status).toBe(403);
    expect((await byManager.json()).error).toBe(OUTSIDE_TEAM);
    expect(await state(employees)).toEqual({ task: "SUBMITTED_FOR_REVIEW", proof: "PENDING" });

    // From company B it does not even exist.
    const fromB = await updateTask(
      request("/api/v1/tasks", employeeB, B.id, { method: "PATCH", body: { id: employees.taskId, decision: "APPROVED" } }),
    );
    expect(fromB.status).toBe(404);
    expect(await state(employees)).toEqual({ task: "SUBMITTED_FOR_REVIEW", proof: "PENDING" });

    // A company-wide approver may review it.
    const byApprover = await updateTask(
      request("/api/v1/tasks", approver, A.id, { method: "PATCH", body: { id: employees.taskId, decision: "APPROVED" } }),
    );
    expect(byApprover.status).toBe(200);
    expect(await state(employees)).toEqual({ task: "COMPLETED", proof: "APPROVED" });
  });
});
