/**
 * Shared set-up for the *-integration tests that act as real people.
 *
 * The only database these tests can reach is PRODUCTION, so they follow
 * the owner's rules (PROJECT-HANDBOOK, rules 10, 11, 18):
 *
 * - They work ONLY inside the two test companies, looked up by slug:
 *   demo-co ("company A") and sunrise-traders-sample ("company B"). No
 *   other company is created, read for assertions, or touched.
 * - They remove what they create, children first, and nothing else.
 * - They never delete audit_events or consent_records (consent is
 *   append-only by trigger; audit rows are never deleted).
 *
 * People who must pass the DPDP consent gate (lib/auth/api-auth.ts) need a
 * current consent record, and consent rows can never be deleted. So those
 * people are a small, FIXED pool (test+flowhrms-it-<tag>@example.invalid):
 * each gets its consent recorded once, ever, and is kept between runs. Their
 * memberships, leave, tasks and payroll rows are made per run and removed.
 *
 * This file is a helper, not a test: nothing here runs on import.
 */
import { randomUUID } from "node:crypto";
import { fixedMobile, uniqueTestMobile } from "./test-mobile";
import type { PrismaClient } from "@/generated/prisma/client";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import { choicesFor } from "@/lib/consent/chain";
import { consentStandings, recordConsents } from "@/lib/consent/record";
import { accessState, isPaused } from "@/lib/billing/pricing";

export const TEST_COMPANY_A = "demo-co";
export const TEST_COMPANY_B = "sunrise-traders-sample";

export interface TestCompany {
  id: string;
  slug: string;
  name: string;
  /** role key -> role id, for the company's own roles. */
  roles: Record<string, string>;
}

export interface TestPerson {
  id: string;
  email: string;
  authUserId: string;
}

/** A unique address for a throwaway person made and removed by one test. */
export function throwawayEmail(tag: string): string {
  return `test+${tag}-${randomUUID().slice(0, 12)}@example.invalid`;
}

/** The address of one of the fixed, reused test people. */
export function fixedEmail(tag: string): string {
  return `test+flowhrms-it-${tag}@example.invalid`;
}

/** Bearer header for the NODE_ENV=test bypass (needs authUserId already set). */
export function bearer(person: { id: string }): string {
  return `Bearer test-token:${person.id}`;
}

/**
 * One of the two test companies, by slug. Refuses to go on if it isn't an
 * active, unpaused company: every route would then refuse for that reason
 * instead of the one under test.
 */
export async function loadTestCompany(db: PrismaClient, slug: string): Promise<TestCompany> {
  if (slug !== TEST_COMPANY_A && slug !== TEST_COMPANY_B) {
    throw new Error(`Only the test companies may be used, not "${slug}".`);
  }
  const tenant = await db.tenant.findUniqueOrThrow({ where: { slug } });
  if (tenant.status !== "ACTIVE") {
    throw new Error(`Test company ${slug} is ${tenant.status}; these tests need it ACTIVE.`);
  }
  if (isPaused(accessState(tenant, new Date()))) {
    throw new Error(`Test company ${slug} is paused (plan ${tenant.plan}); these tests need it running.`);
  }
  const roles: Record<string, string> = {};
  for (const r of await db.role.findMany({ where: { tenantId: tenant.id }, select: { id: true, key: true } })) {
    roles[r.key] = r.id;
  }
  return { id: tenant.id, slug: tenant.slug, name: tenant.name, roles };
}

/** Does this company's role hold the permission? (Reads only.) */
export async function roleHolds(db: PrismaClient, roleId: string, permissionKey: string): Promise<boolean> {
  const n = await db.rolePermission.count({
    where: { roleId, permission: { key: permissionKey } },
  });
  return n > 0;
}

export { uniqueTestMobile, fixedMobile };

/**
 * A fixed test person: found by address or made once, ACTIVE, linked to a
 * made-up sign-in id (no real Supabase account), with a current employee
 * consent. Kept between runs on purpose (see the header).
 */
export async function ensureFixedPerson(db: PrismaClient, tag: string): Promise<TestPerson> {
  const email = fixedEmail(tag);
  let user = await db.user.findUnique({ where: { email } });
  if (!user) {
    user = await db.user.create({
      data: { email, displayName: `IT ${tag}`, status: "ACTIVE", authUserId: randomUUID(), phone: fixedMobile(tag) },
    });
  } else if (user.status !== "ACTIVE" || !user.authUserId) {
    user = await db.user.update({
      where: { id: user.id },
      data: { status: "ACTIVE", authUserId: user.authUserId ?? randomUUID() },
    });
  }
  await ensureEmployeeConsent({ id: user.id, email });
  return { id: user.id, email, authUserId: user.authUserId! };
}

/**
 * The employee notice, accepted once for a fixed test person. Written only
 * when it is not already current, so repeated runs add nothing.
 */
export async function ensureEmployeeConsent(person: { id: string; email: string }): Promise<void> {
  const [standing] = await consentStandings(person.id, ["employee"]);
  if (standing?.status.state === "current") return;
  const doc = CURRENT_DOCUMENTS.employee;
  const choices = choicesFor(doc, doc.purposes.map((p) => p.key));
  if (!choices.ok) throw new Error("The employee notice could not be filled in.");
  await recordConsents([
    {
      noticeKey: "employee",
      subject: "EMPLOYEE",
      action: "GRANTED",
      purposes: choices.choices,
      userId: person.id,
      email: person.email,
      tenantId: null,
      tenantName: null,
      method: "automated-test:integration-fixture",
      ipAddress: null,
      userAgent: null,
    },
  ]);
}

/**
 * Everything a test made, so it can be removed afterwards — children first.
 * Only ids recorded here are ever deleted.
 */
export class TestRecords {
  readonly memberships = new Set<string>();
  readonly payrollRuns = new Set<string>();
  readonly billingPayments = new Set<string>();
  /** Throwaway users (never the fixed pool). */
  readonly users = new Set<string>();

  /** Make (or take back a leftover of) a membership for this person. */
  async addMember(
    db: PrismaClient,
    company: TestCompany,
    userId: string,
    roleKey: string,
    opts: { status?: "ACTIVE" | "INVITED" | "DEACTIVATED" | "SUSPENDED"; reportingToId?: string | null } = {},
  ): Promise<string> {
    const roleId = company.roles[roleKey];
    if (!roleId) throw new Error(`${company.slug} has no ${roleKey} role.`);
    const status = opts.status ?? "ACTIVE";
    const m = await db.tenantMembership.upsert({
      where: { tenantId_userId: { tenantId: company.id, userId } },
      create: { tenantId: company.id, userId, roleId, status, reportingToId: opts.reportingToId ?? null },
      update: { roleId, status, reportingToId: opts.reportingToId ?? null },
    });
    this.memberships.add(m.id);
    return m.id;
  }

  /** A payroll run in a month no real run uses (far future), for this company. */
  async addPayrollRun(
    db: PrismaClient,
    company: TestCompany,
    status: "DRAFT" | "APPROVED",
  ): Promise<string> {
    for (let year = 2099; year > 2089; year -= 1) {
      for (let month = 1; month <= 12; month += 1) {
        const periodMonth = new Date(Date.UTC(year, month - 1, 1));
        const taken = await db.payrollRun.findFirst({ where: { tenantId: company.id, periodMonth } });
        if (taken) continue;
        const run = await db.payrollRun.create({
          data: {
            tenantId: company.id,
            periodMonth,
            status,
            accountantAcknowledged: status === "APPROVED",
            approvedAt: status === "APPROVED" ? new Date() : null,
          },
        });
        this.payrollRuns.add(run.id);
        return run.id;
      }
    }
    throw new Error(`No free test payroll month left in ${company.slug}.`);
  }

  async cleanup(db: PrismaClient): Promise<void> {
    const ids = [...this.memberships];
    if (ids.length > 0) {
      await db.identityProvisioningOperation.deleteMany({ where: { invite: { membershipId: { in: ids } } } });
      await db.employeeInvite.deleteMany({ where: { membershipId: { in: ids } } });
      const tasks = await db.task.findMany({
        where: { OR: [{ assigneeId: { in: ids } }, { createdById: { in: ids } }] },
        select: { id: true },
      });
      const taskIds = tasks.map((t) => t.id);
      if (taskIds.length > 0) {
        // Proof files go with their proof (cascade).
        await db.taskProof.deleteMany({ where: { taskId: { in: taskIds } } });
        await db.task.deleteMany({ where: { id: { in: taskIds } } });
      }
      await db.leaveRequest.deleteMany({ where: { membershipId: { in: ids } } });
      // Adjustments go with their line (cascade).
      await db.payrollLine.deleteMany({ where: { membershipId: { in: ids } } });
      await db.actionRequest.deleteMany({ where: { aboutMembershipId: { in: ids } } });
    }
    if (this.payrollRuns.size > 0) {
      await db.payrollRun.deleteMany({ where: { id: { in: [...this.payrollRuns] } } });
    }
    if (this.billingPayments.size > 0) {
      // Only uninvoiced orders are made by tests; issued invoices can't be deleted.
      await db.billingPayment.deleteMany({ where: { id: { in: [...this.billingPayments] }, invoiceNumber: null } });
    }
    if (ids.length > 0) {
      await db.tenantMembership.updateMany({ where: { id: { in: ids } }, data: { reportingToId: null } });
      await db.tenantMembership.deleteMany({ where: { id: { in: ids } } });
    }
    if (this.users.size > 0) {
      await db.user.deleteMany({ where: { id: { in: [...this.users] } } });
    }
    this.memberships.clear();
    this.payrollRuns.clear();
    this.billingPayments.clear();
    this.users.clear();
  }
}
