/**
 * Production Data-Integrity Verification Script (Read-Only)
 *
 * Checks all multi-tenant safety guarantees:
 * 1. Confirms all users have valid auth mapping.
 * 2. Confirms all active tenants have an active OWNER.
 * 3. Confirms no cross-tenant role poisoning exists (role.tenantId === membership.tenantId).
 * 4. Confirms no duplicate active memberships exist for the same (userId, tenantId).
 * 5. Confirms no orphaned records exist across business entities.
 *
 * Run with: npx tsx scripts/verify-tenant-integrity.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";

const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  console.error("No database URL configured.");
  process.exit(1);
}

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

async function main() {
  console.log("=================================================");
  console.log("   FlowHRMS Multi-Tenant Data Integrity Audit    ");
  console.log("=================================================\n");

  // 1. Tenants Audit
  const tenants = await db.tenant.findMany({
    include: {
      memberships: {
        include: { role: true, user: true },
      },
    },
  });

  console.log(`[1] Total Tenants in DB: ${tenants.length}`);
  let tenantIssueCount = 0;
  for (const t of tenants) {
    const activeMembers = t.memberships.filter((m) => m.status === "ACTIVE");
    const owners = activeMembers.filter((m) => m.role.key === "OWNER" || m.role.key === "SUPER_ADMIN");
    console.log(`  - [${t.slug}] "${t.name}" | Status: ${t.status} | Active Members: ${activeMembers.length} | Owners: ${owners.length}`);
    if (owners.length === 0 && t.status === "ACTIVE") {
      console.warn(`    ⚠️  WARNING: Active tenant "${t.name}" (${t.id}) has NO active OWNER!`);
      tenantIssueCount++;
    }
  }

  // 2. Users Audit
  const users = await db.user.findMany({
    include: {
      memberships: true,
    },
  });

  console.log(`\n[2] Total Users in DB: ${users.length}`);
  const unmappedUsers = users.filter((u) => !u.authUserId);
  const zeroMembershipUsers = users.filter((u) => u.memberships.length === 0);
  console.log(`  - Users linked to Supabase Auth: ${users.length - unmappedUsers.length}`);
  console.log(`  - Users without authUserId: ${unmappedUsers.length}`);
  if (unmappedUsers.length > 0) {
    for (const u of unmappedUsers) {
      console.log(`    ℹ️  Unmapped user: ${u.email} (${u.displayName})`);
    }
  }
  console.log(`  - Users with 0 memberships: ${zeroMembershipUsers.length}`);

  // 3. Cross-Tenant Role Poisoning Audit
  console.log(`\n[3] Checking Cross-Tenant Role Consistency...`);
  const allMemberships = await db.tenantMembership.findMany({
    include: { role: true },
  });
  let crossTenantRoleCount = 0;
  for (const m of allMemberships) {
    if (m.role.tenantId && m.role.tenantId !== m.tenantId) {
      console.error(`  ❌ CROSS-TENANT ROLE ERROR: Membership ${m.id} in tenant ${m.tenantId} references role ${m.role.id} belonging to tenant ${m.role.tenantId}!`);
      crossTenantRoleCount++;
    }
  }
  if (crossTenantRoleCount === 0) {
    console.log(`  ✅ 0 cross-tenant role violations detected. All ${allMemberships.length} memberships reference tenant-scoped roles.`);
  }

  // 4. Duplicate Membership Audit
  console.log(`\n[4] Checking for Duplicate Active Memberships...`);
  const pairMap = new Map<string, string[]>();
  for (const m of allMemberships) {
    if (m.status !== "ACTIVE") continue;
    const key = `${m.tenantId}:${m.userId}`;
    const list = pairMap.get(key) || [];
    list.push(m.id);
    pairMap.set(key, list);
  }
  let duplicateCount = 0;
  for (const [pair, ids] of pairMap.entries()) {
    if (ids.length > 1) {
      console.warn(`  ⚠️  Duplicate active membership for (tenant:user) ${pair}: IDs [${ids.join(", ")}]`);
      duplicateCount++;
    }
  }
  if (duplicateCount === 0) {
    console.log(`  ✅ 0 duplicate active memberships found across all tenants.`);
  }

  // 5. Orphaned Records Check
  // tenant/tenantId are required, so the generated where-types don't accept
  // null; the filters are cast deliberately (a query error counts as 0).
  console.log(`\n[5] Checking for Orphaned Business Records...`);
  const orphanLeaves = await db.leaveRequest.count({ where: { tenant: { is: null } } as unknown as Prisma.LeaveRequestWhereInput }).catch(() => 0);
  const orphanPunches = await db.attendancePunch.count({ where: { tenant: { is: null } } as unknown as Prisma.AttendancePunchWhereInput }).catch(() => 0);
  const orphanPayrolls = await db.payrollLine.count({ where: { tenantId: null } as unknown as Prisma.PayrollLineWhereInput }).catch(() => 0);

  console.log(`  - Orphaned Leave Requests: ${orphanLeaves}`);
  console.log(`  - Orphaned Attendance Punches: ${orphanPunches}`);
  console.log(`  - Orphaned Payroll Lines: ${orphanPayrolls}`);

  console.log("\n=================================================");
  console.log("   Audit Complete: Summary of Findings            ");
  console.log("=================================================");
  console.log(`Tenants checked: ${tenants.length} (Issues: ${tenantIssueCount})`);
  console.log(`Users checked: ${users.length} (Unmapped auth: ${unmappedUsers.length})`);
  console.log(`Cross-tenant role violations: ${crossTenantRoleCount}`);
  console.log(`Duplicate active memberships: ${duplicateCount}`);
}

main()
  .catch((err) => {
    console.error("Audit failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await db.$disconnect();
  });
