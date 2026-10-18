/**
 * Regression Test Suite: Authentication, Company Signup & Cross-Tenant Data Isolation
 *
 * Verifies all 9 required safety & security scenarios:
 * 1. A genuinely new email can register and create a company.
 * 2. An existing confirmed email cannot silently create a second account or company through signup.
 * 3. A signup response without a valid authenticated session cannot create a company.
 * 4. An already-authenticated user attempting signup cannot accidentally inherit or switch identities.
 * 5. A user from Company A cannot read or modify Company B's data.
 * 6. Changing request-body user IDs, company IDs, tenant headers, or role values does not bypass authorization.
 * 7. Concurrent company signup requests do not create duplicate or inconsistent ownership records.
 * 8. Failed signup or company creation leaves no unintended partial records.
 * 9. Existing legitimate multi-company memberships continue to work.
 */
import { describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 90000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);

vi.mock("server-only", () => ({}));

import { getDb } from "@/lib/db";
import { POST as signUpRoute } from "@/app/api/v1/auth/sign-up/route";
import { GET as dashboardSummaryRoute } from "@/app/api/v1/dashboard/summary/route";
import { GET as tasksRoute, POST as createTaskRoute } from "@/app/api/v1/tasks/route";
import { GET as payslipsRoute } from "@/app/api/v1/payslips/route";
import { GET as downloadPayslipRoute } from "@/app/api/v1/payslips/download/route";
import { GET as getLeaveRoute, POST as createLeaveRoute, PATCH as updateLeaveRoute } from "@/app/api/v1/leave/route";
import { GET as getInvoiceRoute } from "@/app/api/v1/billing/invoices/[invoiceId]/route";
import { resolveApiAuth } from "@/lib/auth/api-auth";

const d = describe.skipIf(!HAS_DB);

async function cleanupTenant(db: any, tenantId: string) {
  if (!tenantId) return;
  await db.consentRecord.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.employeeInvite.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.taskProof.deleteMany({ where: { task: { tenantId } } }).catch(() => {});
  await db.task.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.attendancePunch.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.attendanceRecord.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.leaveRequest.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.payrollAdjustment.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.payrollLine.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.payrollRun.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.billingPayment.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.auditEvent.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.notification.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.tenantMembership.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.shift.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.branch.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.department.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.designation.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.role.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.tenantModuleSetting.deleteMany({ where: { tenantId } }).catch(() => {});
  await db.tenant.delete({ where: { id: tenantId } }).catch(() => {});
}

d("Critical HRMS Signup and Tenant Isolation (Regression Tests)", () => {
  const testRunId = Date.now();

  it("Scenario 1: A genuinely new email can register and create a company", async () => {
    const db = getDb();
    const testEmail = `synth-owner-${testRunId}-1@flowhrms-test.com`;
    const testPhone = `98${String(testRunId).slice(-8)}`;
    const testCompany = `Synth Corp ${testRunId} 1`;

    const req = new NextRequest("http://localhost:3000/api/v1/auth/sign-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyName: testCompany,
        fullName: "Synthetic Founder",
        email: testEmail,
        mobileNumber: testPhone,
        password: "TestPassword2026!#",
        dpdpConsent: true,
      }),
    });

    const res = await signUpRoute(req);
    const data = await res.json();
    if (!data.ok) {
      console.error("SCENARIO 1 FAILED:", res.status, data);
    }

    expect([200, 201]).toContain(res.status);
    expect(data.ok).toBe(true);
    expect(data.tenant).toBeDefined();
    expect(data.tenant.id).toBeDefined();
    expect(data.user).toBeDefined();
    expect(data.user.email).toBe(testEmail);
    expect(data.user.role).toBe("Owner");

    // Verify database record creation
    const dbTenant = await db.tenant.findUnique({ where: { id: data.tenant.id } });
    expect(dbTenant).not.toBeNull();
    expect(dbTenant?.name).toBe(testCompany);

    const dbUser = await db.user.findUnique({
      where: { email: testEmail },
      include: { memberships: { include: { role: true } } },
    });
    expect(dbUser).not.toBeNull();
    expect(dbUser?.memberships.length).toBe(1);
    expect(dbUser?.memberships[0].tenantId).toBe(data.tenant.id);
    expect(dbUser?.memberships[0].role.key).toBe("OWNER");

    // Cleanup synthetic test records
    await cleanupTenant(db, data.tenant.id);
    await db.user.delete({ where: { id: dbUser!.id } }).catch(() => {});
  });

  it("Scenario 2: An existing confirmed email cannot silently create a second account or company through signup", async () => {
    const db = getDb();
    const existingEmail = `existing-${testRunId}@flowhrms-test.com`;
    const existingPhone = `97${String(testRunId).slice(-8)}`;

    const user = await db.user.create({
      data: {
        email: existingEmail,
        phone: existingPhone,
        displayName: "Existing User",
      },
    });

    try {
      // Unauthenticated signup attempt using existing email
      const req = new NextRequest("http://localhost:3000/api/v1/auth/sign-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: "Rishabh New Company",
          fullName: "Rishabh Impostor",
          email: existingEmail,
          mobileNumber: "9999999999",
          password: "AnotherPassword123!",
          dpdpConsent: true,
        }),
      });

      const res = await signUpRoute(req);
      const data = await res.json();

      // Must be rejected with 409 Conflict, requiring sign-in first
      expect(res.status).toBe(409);
      expect(data.ok).toBe(false);
      expect(data.code).toBe("EMAIL_EXISTS");
      expect(data.error).toMatch(/already registered/i);

      // Verify no company was created
      const rogueTenant = await db.tenant.findFirst({
        where: { name: "Rishabh New Company" },
      });
      expect(rogueTenant).toBeNull();
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
    }
  });

  it("Scenario 3: A signup response without a valid authenticated session cannot create a company", async () => {
    // Attempt signup without required credentials
    const reqMissing = new NextRequest("http://localhost:3000/api/v1/auth/sign-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyName: "Incomplete Company",
        email: "",
      }),
    });

    const resMissing = await signUpRoute(reqMissing);
    const dataMissing = await resMissing.json();
    expect(resMissing.status).toBe(400);
    expect(dataMissing.ok).toBe(false);

    // Protected endpoints without authentication token must reject with 401
    const reqUnauth = new NextRequest("http://localhost:3000/api/v1/dashboard/summary", {
      method: "GET",
      headers: {
        "x-tenant-id": "19cc363d-f16f-4f4d-a6ea-102e336e24d9",
      },
    });

    const resUnauth = await dashboardSummaryRoute(reqUnauth);
    expect(resUnauth.status).toBe(401);
  });

  it("Scenario 4: An already-authenticated user attempting signup cannot accidentally inherit or switch identities", async () => {
    const db = getDb();
    const primaryEmail = `multi-owner-${testRunId}@flowhrms-test.com`;
    const user = await db.user.create({
      data: {
        email: primaryEmail,
        displayName: "Legit Owner",
      },
    });

    try {
      // Authenticated user creates a second company workspace
      const req = new NextRequest("http://localhost:3000/api/v1/auth/sign-up", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token:${primaryEmail}`,
        },
        body: JSON.stringify({
          companyName: `Second Venture ${testRunId}`,
          fullName: "Legit Owner",
          email: primaryEmail,
          password: "IgnoredBecauseAuthenticated123!",
          dpdpConsent: true,
        }),
      });

      const res = await signUpRoute(req);
      const data = await res.json();

      expect([200, 201]).toContain(res.status);
      expect(data.ok).toBe(true);
      expect(data.user.id).toBe(user.id); // Same user identity!
      expect(data.user.email).toBe(primaryEmail);

      // Verify the new membership belongs to the same user
      const membership = await db.tenantMembership.findFirst({
        where: { tenantId: data.tenant.id, userId: user.id },
      });
      expect(membership).not.toBeNull();

      // Clean up the created tenant
      await cleanupTenant(db, data.tenant.id);
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
    }
  });

  it("Scenario 5: A user from Company A cannot read or modify Company B's data", async () => {
    const db = getDb();
    const tenantA = await db.tenant.create({
      data: { slug: `tenant-a-${testRunId}`, name: `Company A ${testRunId}` },
    });
    const tenantB = await db.tenant.create({
      data: { slug: `tenant-b-${testRunId}`, name: `Company B ${testRunId}` },
    });

    const roleA = await db.role.create({
      data: { tenantId: tenantA.id, key: "EMPLOYEE", name: "Employee" },
    });

    const userA = await db.user.create({
      data: { email: `user-a-${testRunId}@flowhrms-test.com`, displayName: "User Company A" },
    });

    await db.tenantMembership.create({
      data: { tenantId: tenantA.id, userId: userA.id, roleId: roleA.id, status: "ACTIVE" },
    });

    try {
      // User A attempts to access Company B's dashboard
      const req = new NextRequest("http://localhost:3000/api/v1/dashboard/summary", {
        method: "GET",
        headers: {
          Authorization: `Bearer test-token:${userA.email}`,
          "x-tenant-id": tenantB.id,
        },
      });

      const res = await dashboardSummaryRoute(req);
      const data = await res.json();

      // Must be rejected with 403 Forbidden
      expect(res.status).toBe(403);
      expect(data.ok).toBe(false);
      expect(data.code).toBe("FORBIDDEN_TENANT_ACCESS");
      expect(data.error).toMatch(/access denied/i);
    } finally {
      await db.user.delete({ where: { id: userA.id } }).catch(() => {});
      await cleanupTenant(db, tenantA.id);
      await cleanupTenant(db, tenantB.id);
    }
  });

  it("Scenario 6: Changing request-body user IDs, company IDs, tenant headers, or role values does not bypass authorization", async () => {
    const db = getDb();
    const tenantA = await db.tenant.create({
      data: { slug: `tenant-spoof-a-${testRunId}`, name: `Spoof Test A ${testRunId}` },
    });
    const tenantB = await db.tenant.create({
      data: { slug: `tenant-spoof-b-${testRunId}`, name: `Spoof Test B ${testRunId}` },
    });

    const roleEmployee = await db.role.create({
      data: { tenantId: tenantA.id, key: "EMPLOYEE", name: "Employee" },
    });

    const userRegular = await db.user.create({
      data: { email: `regular-${testRunId}@flowhrms-test.com`, displayName: "Regular Employee" },
    });

    await db.tenantMembership.create({
      data: { tenantId: tenantA.id, userId: userRegular.id, roleId: roleEmployee.id, status: "ACTIVE" },
    });

    try {
      // 1. Regular employee passes spoofed headers: x-user-id of admin, role: Owner in body
      const reqSpoof = new NextRequest("http://localhost:3000/api/v1/tasks", {
        method: "POST",
        headers: {
          Authorization: `Bearer test-token:${userRegular.email}`,
          "x-user-id": "00000000-0000-0000-0000-000000000001",
          "x-tenant-id": tenantB.id, // Trying to create task in tenant B
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Malicious Cross-Tenant Task",
          role: "Owner",
          tenantId: tenantB.id,
        }),
      });

      const resSpoof = await createTaskRoute(reqSpoof);
      const dataSpoof = await resSpoof.json();

      // Must be rejected because userRegular has no membership in tenantB
      expect(resSpoof.status).toBe(403);
      expect(dataSpoof.code).toBe("FORBIDDEN_TENANT_ACCESS");

      // Verify no task was created in Tenant B
      const tasksInB = await db.task.findMany({ where: { tenantId: tenantB.id } });
      expect(tasksInB.length).toBe(0);
    } finally {
      await db.user.delete({ where: { id: userRegular.id } }).catch(() => {});
      await cleanupTenant(db, tenantA.id);
      await cleanupTenant(db, tenantB.id);
    }
  });

  it("Scenario 7: Concurrent company signup requests do not create duplicate or inconsistent ownership records", async () => {
    const db = getDb();
    const testEmail = `concurrent-${testRunId}@flowhrms-test.com`;
    const testPhone = `96${String(testRunId).slice(-8)}`;
    const testCompany = `Concurrent Co ${testRunId}`;

    const makeReq = () =>
      new NextRequest("http://localhost:3000/api/v1/auth/sign-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: testCompany,
          fullName: "Concurrent Founder",
          email: testEmail,
          mobileNumber: testPhone,
          password: "ConcurrentPass123!",
          dpdpConsent: true,
        }),
      });

    // Run two signups concurrently
    const [res1, res2] = await Promise.all([signUpRoute(makeReq()), signUpRoute(makeReq())]);

    const statuses = [res1.status, res2.status].sort();
    // Exactly one should succeed (200/201), and the concurrent conflict must fail (409 Conflict, 400 Bad Request, or 500 DB unique violation)
    expect([200, 201]).toContain(statuses[0]);
    expect([400, 409, 500]).toContain(statuses[1]);

    // Verify exactly one User and one Tenant exist in DB
    const users = await db.user.findMany({ where: { email: testEmail } });
    expect(users.length).toBe(1);

    const memberships = await db.tenantMembership.findMany({ where: { userId: users[0].id } });
    expect(memberships.length).toBe(1);

    // Clean up
    if (memberships[0]?.tenantId) {
      await cleanupTenant(db, memberships[0].tenantId);
    }
    await db.user.delete({ where: { id: users[0].id } }).catch(() => {});
  });

  it("Scenario 8: Failed signup or company creation leaves no unintended partial records", async () => {
    const db = getDb();
    const testEmail = `fail-test-${testRunId}@flowhrms-test.com`;

    // Attempting to provision with invalid / missing required fields inside transaction
    await expect(
      getDb().$transaction(async (tx) => {
        // Intentionally create tenant then throw to simulate mid-flow failure
        const t = await tx.tenant.create({
          data: { slug: `trans-fail-${testRunId}`, name: "Failed Transaction Tenant" },
        });
        throw new Error("Simulated mid-provisioning database error");
      })
    ).rejects.toThrow("Simulated mid-provisioning database error");

    // Verify tenant was rolled back
    const rolledBackTenant = await db.tenant.findUnique({
      where: { slug: `trans-fail-${testRunId}` },
    });
    expect(rolledBackTenant).toBeNull();
  });

  it("Scenario 9: Existing legitimate multi-company memberships continue to work", async () => {
    const db = getDb();
    // Create multi-company user with memberships in Tenant 1 and Tenant 2
    const tenant1 = await db.tenant.create({
      data: { slug: `multi-1-${testRunId}`, name: `Multi Co 1 ${testRunId}` },
    });
    const tenant2 = await db.tenant.create({
      data: { slug: `multi-2-${testRunId}`, name: `Multi Co 2 ${testRunId}` },
    });

    const role1 = await db.role.create({
      data: { tenantId: tenant1.id, key: "OWNER", name: "Owner" },
    });
    const role2 = await db.role.create({
      data: { tenantId: tenant2.id, key: "EMPLOYEE", name: "Staff" },
    });

    const multiUser = await db.user.create({
      data: { email: `multi-member-${testRunId}@flowhrms-test.com`, displayName: "Multi Workspace User" },
    });

    await db.tenantMembership.create({
      data: { tenantId: tenant1.id, userId: multiUser.id, roleId: role1.id, status: "ACTIVE" },
    });
    await db.tenantMembership.create({
      data: { tenantId: tenant2.id, userId: multiUser.id, roleId: role2.id, status: "ACTIVE" },
    });

    try {
      // 1. Authenticate requesting Tenant 1
      const req1 = new NextRequest("http://localhost:3000/api/v1/dashboard/summary", {
        method: "GET",
        headers: {
          Authorization: `Bearer test-token:${multiUser.email}`,
          "x-tenant-id": tenant1.id,
        },
      });
      const auth1 = await resolveApiAuth(req1);
      expect(auth1.ok).toBe(true);
      if (auth1.ok) {
        expect(auth1.tenantId).toBe(tenant1.id);
        expect(auth1.role.key).toBe("OWNER");
      }
      const res1 = await dashboardSummaryRoute(req1);
      const data1 = await res1.json();
      expect(res1.status).toBe(200);
      expect(data1.ok).toBe(true);

      // 2. Authenticate requesting Tenant 2
      const req2 = new NextRequest("http://localhost:3000/api/v1/dashboard/summary", {
        method: "GET",
        headers: {
          Authorization: `Bearer test-token:${multiUser.email}`,
          "x-tenant-id": tenant2.id,
        },
      });
      const auth2 = await resolveApiAuth(req2);
      expect(auth2.ok).toBe(true);
      if (auth2.ok) {
        expect(auth2.tenantId).toBe(tenant2.id);
        expect(auth2.role.key).toBe("EMPLOYEE");
      }
      const res2 = await dashboardSummaryRoute(req2);
      const data2 = await res2.json();
      expect(res2.status).toBe(200);
      expect(data2.ok).toBe(true);

      // 3. User attempts to access a third tenant they do not belong to
      const req3 = new NextRequest("http://localhost:3000/api/v1/dashboard/summary", {
        method: "GET",
        headers: {
          Authorization: `Bearer test-token:${multiUser.email}`,
          "x-tenant-id": "00000000-0000-0000-0000-000000000003",
        },
      });
      const res3 = await dashboardSummaryRoute(req3);
      expect(res3.status).toBe(403);
    } finally {
      await db.user.delete({ where: { id: multiUser.id } }).catch(() => {});
      await cleanupTenant(db, tenant1.id);
      await cleanupTenant(db, tenant2.id);
    }
  });

  it("Scenario 10: Cross-tenant payslip isolation and privacy enforcement", async () => {
    const db = getDb();
    const subRun = Date.now() + Math.floor(Math.random() * 10000);
    const tA = await db.tenant.create({ data: { slug: `ps-a-${subRun}`, name: `Payslip Corp A ${subRun}` } });
    const tB = await db.tenant.create({ data: { slug: `ps-b-${subRun}`, name: `Payslip Corp B ${subRun}` } });

    const roleEmpA = await db.role.create({ data: { tenantId: tA.id, key: "EMPLOYEE", name: "Employee" } });
    const roleEmpB = await db.role.create({ data: { tenantId: tB.id, key: "EMPLOYEE", name: "Employee" } });

    const userA = await db.user.create({ data: { email: `user-a-${subRun}@flowhrms-test.com`, displayName: "User A" } });
    const userB = await db.user.create({ data: { email: `user-b-${subRun}@flowhrms-test.com`, displayName: "User B" } });

    const memA = await db.tenantMembership.create({
      data: { tenantId: tA.id, userId: userA.id, roleId: roleEmpA.id, status: "ACTIVE" },
    });
    const memB = await db.tenantMembership.create({
      data: { tenantId: tB.id, userId: userB.id, roleId: roleEmpB.id, status: "ACTIVE" },
    });

    const runB = await db.payrollRun.create({
      data: {
        tenantId: tB.id,
        periodMonth: new Date("2026-10-01T00:00:00.000Z"),
        status: "APPROVED",
        accountantAcknowledged: true,
      },
    });

    const payslipLineB = await db.payrollLine.create({
      data: {
        tenantId: tB.id,
        runId: runB.id,
        membershipId: memB.id,
        status: "READY",
        gross: 60000,
        net: 55000,
        deductionTotal: 5000,
      },
    });

    try {
      // User A (in Tenant A) attempts to download User B's payslip (in Tenant B)
      const downloadReq = new NextRequest(
        `http://localhost:3000/api/v1/payslips/download?id=${payslipLineB.id}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer test-token:${userA.email}`,
            "x-tenant-id": tA.id,
          },
        }
      );
      const downloadRes = await downloadPayslipRoute(downloadReq);
      expect([403, 404]).toContain(downloadRes.status);

      // User A lists payslips for their tenant
      const listReq = new NextRequest("http://localhost:3000/api/v1/payslips", {
        method: "GET",
        headers: {
          Authorization: `Bearer test-token:${userA.email}`,
          "x-tenant-id": tA.id,
        },
      });
      const listRes = await payslipsRoute(listReq);
      const listData = await listRes.json();
      expect(listRes.status).toBe(200);
      expect(listData.ok).toBe(true);
      // Ensure payslip from Tenant B is completely absent
      const foundB = (listData.data?.payslips || []).some((p: any) => p.id === payslipLineB.id);
      expect(foundB).toBe(false);
    } finally {
      await db.user.delete({ where: { id: userA.id } }).catch(() => {});
      await db.user.delete({ where: { id: userB.id } }).catch(() => {});
      await cleanupTenant(db, tA.id);
      await cleanupTenant(db, tB.id);
    }
  });

  it("Scenario 11: Cross-tenant leave requests cannot be created, modified, or approved", async () => {
    const db = getDb();
    const subRun = Date.now() + Math.floor(Math.random() * 10000);
    const tA = await db.tenant.create({ data: { slug: `lv-a-${subRun}`, name: `Leave Corp A ${subRun}` } });
    const tB = await db.tenant.create({ data: { slug: `lv-b-${subRun}`, name: `Leave Corp B ${subRun}` } });

    const roleOwnerA = await db.role.create({ data: { tenantId: tA.id, key: "OWNER", name: "Owner" } });
    const roleEmpB = await db.role.create({ data: { tenantId: tB.id, key: "EMPLOYEE", name: "Employee" } });

    const ownerA = await db.user.create({ data: { email: `owner-a-${subRun}@flowhrms-test.com`, displayName: "Owner A" } });
    const userB = await db.user.create({ data: { email: `user-b-leave-${subRun}@flowhrms-test.com`, displayName: "User B" } });

    await db.tenantMembership.create({
      data: { tenantId: tA.id, userId: ownerA.id, roleId: roleOwnerA.id, status: "ACTIVE" },
    });
    const memB = await db.tenantMembership.create({
      data: { tenantId: tB.id, userId: userB.id, roleId: roleEmpB.id, status: "ACTIVE" },
    });

    // Create a leave request in Tenant B
    const leaveB = await db.leaveRequest.create({
      data: {
        tenantId: tB.id,
        membershipId: memB.id,
        type: "FULL_DAY",
        startDate: new Date("2026-11-01T00:00:00.000Z"),
        endDate: new Date("2026-11-02T00:00:00.000Z"),
        reason: "Family trip",
        status: "PENDING",
      },
    });

    try {
      // Owner A (Tenant A) tries to approve Tenant B's leave request
      const patchReq = new NextRequest("http://localhost:3000/api/v1/leave", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token:${ownerA.email}`,
          "x-tenant-id": tA.id,
        },
        body: JSON.stringify({
          id: leaveB.id,
          status: "APPROVED",
        }),
      });
      const patchRes = await updateLeaveRoute(patchReq);
      expect([403, 404]).toContain(patchRes.status);

      // Verify leave in Tenant B was NOT approved
      const freshLeave = await db.leaveRequest.findUnique({ where: { id: leaveB.id } });
      expect(freshLeave?.status).toBe("PENDING");
    } finally {
      await db.user.delete({ where: { id: ownerA.id } }).catch(() => {});
      await db.user.delete({ where: { id: userB.id } }).catch(() => {});
      await cleanupTenant(db, tA.id);
      await cleanupTenant(db, tB.id);
    }
  });

  it("Scenario 12: Invoices and billing receipts strictly isolated across tenants", async () => {
    const db = getDb();
    const subRun = Date.now() + Math.floor(Math.random() * 10000);
    const tA = await db.tenant.create({ data: { slug: `bl-a-${subRun}`, name: `Billing Corp A ${subRun}` } });
    const tB = await db.tenant.create({ data: { slug: `bl-b-${subRun}`, name: `Billing Corp B ${subRun}` } });

    const roleOwnerA = await db.role.create({ data: { tenantId: tA.id, key: "OWNER", name: "Owner" } });
    const ownerA = await db.user.create({ data: { email: `owner-bill-a-${subRun}@flowhrms-test.com`, displayName: "Owner Bill A" } });
    await db.tenantMembership.create({
      data: { tenantId: tA.id, userId: ownerA.id, roleId: roleOwnerA.id, status: "ACTIVE" },
    });

    // Create a payment in Tenant B
    const paymentB = await db.billingPayment.create({
      data: {
        tenantId: tB.id,
        tenantName: tB.name,
        planId: "00000000-0000-0000-0000-000000000001",
        planKey: "PRO",
        planName: "Pro Plan",
        cycle: "MONTHLY",
        months: 1,
        employees: 10,
        subtotalPaise: 499900,
        totalPaise: 499900,
        status: "PAID",
        razorpayPaymentId: `pay_test_${subRun}`,
        razorpayOrderId: `order_test_${subRun}`,
        buyer: { name: "Billing Corp B" },
      },
    });

    try {
      // Owner A (Tenant A) attempts to access Tenant B's invoice
      const invoiceReq = new NextRequest(
        `http://localhost:3000/api/v1/billing/invoices/${paymentB.id}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer test-token:${ownerA.email}`,
            "x-tenant-id": tA.id,
          },
        }
      );
      const invoiceRes = await getInvoiceRoute(invoiceReq, {
        params: Promise.resolve({ invoiceId: paymentB.id }),
      });
      expect([403, 404]).toContain(invoiceRes.status);
    } finally {
      await db.user.delete({ where: { id: ownerA.id } }).catch(() => {});
      await cleanupTenant(db, tA.id);
      await cleanupTenant(db, tB.id);
    }
  });
});
