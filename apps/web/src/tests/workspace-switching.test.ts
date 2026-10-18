/**
 * Integration Test Suite: Multi-Tenant Workspace Switching & Onboarding
 *
 * Verifies:
 * 1. GET /api/v1/tenants: Lists all accessible tenant workspaces for authenticated user.
 * 2. POST /api/v1/tenants: Authenticated user creates a 2nd company workspace atomically,
 *    gets OWNER role, while preserving existing memberships.
 * 3. x-tenant-id Header Enforcement: resolveApiAuth binds strictly to requested tenant if authorized,
 *    and rejects foreign tenants with 403 TENANT_ACCESS_DENIED.
 * 4. Multi-Membership Coexistence: User switching between active workspaces maintains isolated roles.
 * 5. Accept Invite for Existing User: Gracefully links existing account without duplicate email error.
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
import { GET as getTenantsRoute, POST as createTenantRoute } from "@/app/api/v1/tenants/route";
import { resolveApiAuth } from "@/lib/auth/api-auth";
import { acceptInviteAction } from "@/lib/invites/accept";
import { hashInviteToken, generateInviteToken } from "@/lib/invites/token";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";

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

d("Multi-Tenant Workspace Switching & Onboarding Integration Suite", () => {
  it("Scenario 1: GET /api/v1/tenants lists all active workspaces and flags active tenant correctly", async () => {
    const db = getDb();
    const subRun = Date.now() + Math.floor(Math.random() * 10000);

    const user = await db.user.create({
      data: {
        email: `ws-user-${subRun}@flowhrms-test.com`,
        displayName: "Workspace User",
        status: "ACTIVE",
      },
    });

    const t1 = await db.tenant.create({
      data: { slug: `ws-corp-1-${subRun}`, name: `Workspace Corp 1 ${subRun}` },
    });
    const t2 = await db.tenant.create({
      data: { slug: `ws-corp-2-${subRun}`, name: `Workspace Corp 2 ${subRun}` },
    });
    const tForeign = await db.tenant.create({
      data: { slug: `ws-corp-foreign-${subRun}`, name: `Foreign Corp ${subRun}` },
    });

    const role1 = await db.role.create({
      data: { tenantId: t1.id, key: "OWNER", name: "Owner" },
    });
    const role2 = await db.role.create({
      data: { tenantId: t2.id, key: "EMPLOYEE", name: "Field Employee" },
    });

    await db.tenantMembership.create({
      data: { tenantId: t1.id, userId: user.id, roleId: role1.id, status: "ACTIVE" },
    });
    await db.tenantMembership.create({
      data: { tenantId: t2.id, userId: user.id, roleId: role2.id, status: "ACTIVE" },
    });

    try {
      // 1. Fetch workspaces specifying t2 as x-tenant-id
      const req = new NextRequest("http://localhost:3000/api/v1/tenants", {
        method: "GET",
        headers: {
          Authorization: `Bearer test-token:${user.email}`,
          "x-tenant-id": t2.id,
        },
      });

      const res = await getTenantsRoute(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.tenants).toHaveLength(2);

      const returnedT1 = data.tenants.find((t: any) => t.id === t1.id);
      const returnedT2 = data.tenants.find((t: any) => t.id === t2.id);
      const returnedForeign = data.tenants.find((t: any) => t.id === tForeign.id);

      expect(returnedT1).toBeDefined();
      expect(returnedT1.isOwner).toBe(true);
      expect(returnedT1.isActive).toBe(false);

      expect(returnedT2).toBeDefined();
      expect(returnedT2.isOwner).toBe(false);
      expect(returnedT2.isActive).toBe(true);

      // Foreign tenant should not be listed
      expect(returnedForeign).toBeUndefined();
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await cleanupTenant(db, t1.id);
      await cleanupTenant(db, t2.id);
      await cleanupTenant(db, tForeign.id);
    }
  });

  it("Scenario 2: POST /api/v1/tenants creates a 2nd workspace atomically and assigns OWNER role", async () => {
    const db = getDb();
    const subRun = Date.now() + Math.floor(Math.random() * 10000);

    const user = await db.user.create({
      data: {
        email: `multi-owner-${subRun}@flowhrms-test.com`,
        displayName: "Multi Owner",
        status: "ACTIVE",
      },
    });

    // Initial company
    const tInit = await db.tenant.create({
      data: { slug: `init-corp-${subRun}`, name: `Initial Corp ${subRun}` },
    });
    const roleInit = await db.role.create({
      data: { tenantId: tInit.id, key: "EMPLOYEE", name: "Employee" },
    });
    await db.tenantMembership.create({
      data: { tenantId: tInit.id, userId: user.id, roleId: roleInit.id, status: "ACTIVE" },
    });

    let newTenantId: string | null = null;

    try {
      // User creates a 2nd company via POST /api/v1/tenants
      const newCompanyName = `Expansion Logistics ${subRun}`;
      const postReq = new NextRequest("http://localhost:3000/api/v1/tenants", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token:${user.email}`,
        },
        body: JSON.stringify({
          companyName: newCompanyName,
          industry: "Transportation",
          teamSize: "25",
          city: "Mumbai",
          state: "Maharashtra",
        }),
      });

      const postRes = await createTenantRoute(postReq);
      const postData = await postRes.json();

      expect(postRes.status).toBe(200);
      expect(postData.ok).toBe(true);
      expect(postData.tenant?.id).toBeDefined();

      newTenantId = postData.tenant.id;

      // Verify that user now has 2 distinct active memberships
      const memberships = await db.tenantMembership.findMany({
        where: { userId: user.id, status: "ACTIVE" },
        include: { role: true, tenant: true },
      });

      expect(memberships).toHaveLength(2);

      const initMem = memberships.find((m) => m.tenantId === tInit.id);
      const newMem = memberships.find((m) => m.tenantId === newTenantId);

      expect(initMem).toBeDefined();
      expect(initMem?.role.key).toBe("EMPLOYEE");

      expect(newMem).toBeDefined();
      expect(newMem?.role.key).toBe("OWNER");
      expect(newMem?.tenant.name).toBe(newCompanyName);
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await cleanupTenant(db, tInit.id);
      if (newTenantId) await cleanupTenant(db, newTenantId);
    }
  });

  it("Scenario 3: resolveApiAuth enforces strict workspace boundaries with x-tenant-id", async () => {
    const db = getDb();
    const subRun = Date.now() + Math.floor(Math.random() * 10000);

    const user = await db.user.create({
      data: {
        email: `boundary-user-${subRun}@flowhrms-test.com`,
        displayName: "Boundary User",
        status: "ACTIVE",
      },
    });

    const authorizedTenant = await db.tenant.create({
      data: { slug: `auth-corp-${subRun}`, name: `Auth Corp ${subRun}` },
    });
    const unauthorizedTenant = await db.tenant.create({
      data: { slug: `unauth-corp-${subRun}`, name: `Unauth Corp ${subRun}` },
    });

    const role = await db.role.create({
      data: { tenantId: authorizedTenant.id, key: "EMPLOYEE", name: "Staff" },
    });

    await db.tenantMembership.create({
      data: {
        tenantId: authorizedTenant.id,
        userId: user.id,
        roleId: role.id,
        status: "ACTIVE",
      },
    });

    try {
      // 1. Requesting the authorized tenant should succeed
      const okReq = new NextRequest("http://localhost:3000/api/v1/attendance/today", {
        headers: {
          Authorization: `Bearer test-token:${user.email}`,
          "x-tenant-id": authorizedTenant.id,
        },
      });
      const okAuth = await resolveApiAuth(okReq);
      expect(okAuth.ok).toBe(true);
      if (okAuth.ok) {
        expect(okAuth.tenant.id).toBe(authorizedTenant.id);
        expect(okAuth.user.id).toBe(user.id);
      }

      // 2. Requesting the unauthorized tenant MUST return 403 TENANT_ACCESS_DENIED
      const deniedReq = new NextRequest("http://localhost:3000/api/v1/attendance/today", {
        headers: {
          Authorization: `Bearer test-token:${user.email}`,
          "x-tenant-id": unauthorizedTenant.id,
        },
      });
      const deniedAuth = await resolveApiAuth(deniedReq);
      expect(deniedAuth.ok).toBe(false);
      if (!deniedAuth.ok) {
        expect(deniedAuth.status).toBe(403);
        expect(deniedAuth.code).toBe("FORBIDDEN_TENANT_ACCESS");
      }
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await cleanupTenant(db, authorizedTenant.id);
      await cleanupTenant(db, unauthorizedTenant.id);
    }
  });

  it("Scenario 4: Accept invite for already registered user links membership safely", async () => {
    const db = getDb();
    const subRun = Date.now() + Math.floor(Math.random() * 10000);

    // Existing user in FlowHRMS
    const existingUser = await db.user.create({
      data: {
        email: `invitee-${subRun}@flowhrms-test.com`,
        displayName: "Invitee Person",
        status: "ACTIVE",
      },
    });

    // Tenant where invite is issued
    const inviteTenant = await db.tenant.create({
      data: { slug: `inv-corp-${subRun}`, name: `Invite Corp ${subRun}` },
    });
    const inviteRole = await db.role.create({
      data: { tenantId: inviteTenant.id, key: "EMPLOYEE", name: "Staff Member" },
    });

    // Create membership in INVITED state
    const invitedMembership = await db.tenantMembership.create({
      data: {
        tenantId: inviteTenant.id,
        userId: existingUser.id,
        roleId: inviteRole.id,
        status: "INVITED",
      },
    });

    const rawToken = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: inviteTenant.id,
        membershipId: invitedMembership.id,
        tokenHash: hashInviteToken(rawToken),
        sentToEmail: existingUser.email,
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    try {
      // Existing user accepts invite
      const res = await acceptInviteAction({
        token: rawToken,
        password: "ValidPass123!@#",
        consents: {
          employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
        },
      });

      expect(res.ok).toBe(true);

      // Verify that invited membership is now ACTIVE
      const membership = await db.tenantMembership.findUnique({
        where: { id: invitedMembership.id },
      });
      expect(membership?.status).toBe("ACTIVE");

      // Verify invite status is ACCEPTED
      const updatedInvite = await db.employeeInvite.findUnique({
        where: { id: invite.id },
      });
      expect(updatedInvite?.status).toBe("ACCEPTED");

      // Verify only 1 User record exists for this email
      const users = await db.user.findMany({
        where: { email: existingUser.email },
      });
      expect(users).toHaveLength(1);
    } finally {
      await db.user.delete({ where: { id: existingUser.id } }).catch(() => {});
      await cleanupTenant(db, inviteTenant.id);
    }
  });
});
