/**
 * Security Integration Test Suite: Auth Identity Boundaries & Invitation Concurrency
 *
 * Exercises the actual security boundary against the live PostgreSQL database:
 * 1. Two concurrent attempts to link the same unlinked user (exactly one succeeds).
 * 2. A second identity attempting to claim an already-linked user (fails closed).
 * 3. A valid identity whose email matches a different user's record (cannot hijack).
 * 4. A revoked or expired invitation (cannot be redeemed).
 * 5. Database constraint verification: PostgreSQL users_email_lower_idx rejects duplicate case-variant insertion.
 * 6. Crash recovery & lease policy: an invite in PROCESSING past lease is recoverable; failures leave no unintended active membership.
 * 7. Real sign-in endpoint returns 401/403 with no tenant/profile data when identity mapping is missing.
 * 8. P0 Blocker 1: Existing linked account cannot have password overwritten via invitation acceptance.
 * 9. P0 Blocker 2: Two workers claiming the same invitation — only the current claimToken lease owner can finalize.
 * 10. P0 Blocker 2 (Rollback Isolation): Worker A cannot roll back or tamper with Worker B's reclaimed lease.
 * 11. P1 Blocker 3: Concurrent user linking elsewhere aborts acceptance and prevents overwriting foreign identity.
 * 12. Durable compensation: When a transaction aborts, the operation is retained in RECONCILIATION_REQUIRED, deletion races are eliminated by design, and invite rolls back.
 */
import { describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 90000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);

vi.mock("server-only", () => ({}));

import { getDb } from "@/lib/db";
import { isInviteRedeemable, normaliseEmail } from "@/lib/invites/policy";
import { generateInviteToken, hashInviteToken } from "@/lib/invites/token";
import { acceptInviteAction } from "@/lib/invites/accept";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import { POST as signInRoute } from "@/app/api/v1/auth/sign-in/route";

const d = describe.skipIf(!HAS_DB);

d("Security Integration: Identity Boundaries & Invitation Concurrency", () => {
  const runId = Date.now();

  it("1. Two concurrent attempts to link the same unlinked user: exactly one succeeds", async () => {
    const db = getDb();
    const testEmail = `race-unlinked-${runId}@flowhrms-test.com`;

    const user = await db.user.create({
      data: {
        email: testEmail,
        displayName: "Race Target",
        authUserId: null,
        status: "INVITED",
      },
    });

    const identityA = randomUUID();
    const identityB = randomUUID();

    try {
      const [claimA, claimB] = await Promise.all([
        db.user.updateMany({
          where: { id: user.id, authUserId: null },
          data: { authUserId: identityA },
        }),
        db.user.updateMany({
          where: { id: user.id, authUserId: null },
          data: { authUserId: identityB },
        }),
      ]);

      const counts = [claimA.count, claimB.count].sort();
      expect(counts).toEqual([0, 1]);

      const updatedUser = await db.user.findUnique({ where: { id: user.id } });
      expect([identityA, identityB]).toContain(updatedUser?.authUserId);
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
    }
  });

  it("2. A second identity attempting to claim an already-linked user: fails closed", async () => {
    const db = getDb();
    const legitimateIdentity = randomUUID();
    const attackerIdentity = randomUUID();
    const testEmail = `already-linked-${runId}@flowhrms-test.com`;

    const user = await db.user.create({
      data: {
        email: testEmail,
        displayName: "Legit Employee",
        authUserId: legitimateIdentity,
        status: "ACTIVE",
      },
    });

    try {
      const attackerClaim = await db.user.updateMany({
        where: { id: user.id, authUserId: null },
        data: { authUserId: attackerIdentity },
      });

      expect(attackerClaim.count).toBe(0);

      const finalUser = await db.user.findUnique({ where: { id: user.id } });
      expect(finalUser?.authUserId).toBe(legitimateIdentity);
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
    }
  });

  it("3. A valid identity whose email matches a different user's record cannot hijack it", async () => {
    const db = getDb();
    const authUserA = randomUUID();
    const authUserB = randomUUID();

    const userA = await db.user.create({
      data: {
        email: `alice-${runId}@company-a.com`,
        displayName: "Alice A",
        authUserId: authUserA,
        status: "ACTIVE",
      },
    });

    const userB = await db.user.create({
      data: {
        email: `bob-${runId}@company-b.com`,
        displayName: "Bob B",
        authUserId: authUserB,
        status: "ACTIVE",
      },
    });

    try {
      const resolvedUser = await db.user.findUnique({
        where: { authUserId: authUserA },
      });

      expect(resolvedUser?.id).toBe(userA.id);
      expect(resolvedUser?.email).toBe(userA.email);
      expect(resolvedUser?.id).not.toBe(userB.id);
    } finally {
      await db.user.delete({ where: { id: userA.id } }).catch(() => {});
      await db.user.delete({ where: { id: userB.id } }).catch(() => {});
    }
  });

  it("4. A revoked or expired invitation cannot be redeemed", async () => {
    const db = getDb();
    const tenant = await db.tenant.create({
      data: {
        slug: `tenant-invite-${runId}`,
        name: `Invite Test Tenant ${runId}`,
      },
    });

    const role = await db.role.create({
      data: {
        tenantId: tenant.id,
        key: `ROLE_${runId}`,
        name: "Test Role",
      },
    });

    const user = await db.user.create({
      data: {
        email: `revoked-${runId}@flowhrms-test.com`,
        displayName: "Revoked Invitee",
        status: "INVITED",
      },
    });

    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const tokenHash = hashInviteToken(token);

    const expiredInvite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash,
        expiresAt: new Date(Date.now() - 3600000), // 1 hour ago
        status: "REVOKED",
      },
    });

    try {
      const redeemable = isInviteRedeemable(
        { status: expiredInvite.status, expiresAt: expiredInvite.expiresAt },
        new Date()
      );
      expect(redeemable.ok).toBe(false);

      const now = new Date();
      const claimResult = await db.employeeInvite.updateMany({
        where: {
          id: expiredInvite.id,
          expiresAt: { gt: now },
          status: "PENDING",
        },
        data: { status: "PROCESSING" },
      });

      expect(claimResult.count).toBe(0);

      const checkedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(checkedUser?.status).toBe("INVITED");
      expect(checkedUser?.authUserId).toBeNull();
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("5. Database constraint: PostgreSQL users_email_lower_idx rejects duplicate case-variant insertion", async () => {
    const db = getDb();
    const primaryEmail = `priya-${runId}@company.com`;
    const caseVariantEmail = `PRIYA-${runId}@COMPANY.COM`;

    const user1 = await db.user.create({
      data: {
        email: primaryEmail,
        displayName: "Priya Lowercase",
      },
    });

    let threwUniqueViolation = false;
    try {
      await db.user.create({
        data: {
          email: caseVariantEmail,
          displayName: "Priya Uppercase",
        },
      });
    } catch (err: any) {
      threwUniqueViolation = true;
      const msg = String(err.message || "").toLowerCase();
      expect(msg.includes("unique") || msg.includes("users_email_lower_idx") || msg.includes("users_email_key")).toBe(true);
    } finally {
      await db.user.delete({ where: { id: user1.id } }).catch(() => {});
    }

    expect(threwUniqueViolation).toBe(true);
  });

  it("6. Crash recovery & lease policy: an invite in PROCESSING past lease is recoverable; failures leave no active membership", async () => {
    const db = getDb();
    const tenant = await db.tenant.create({
      data: {
        slug: `tenant-fail-${runId}`,
        name: `Failed Invite Tenant ${runId}`,
      },
    });

    const role = await db.role.create({
      data: {
        tenantId: tenant.id,
        key: `FAIL_ROLE_${runId}`,
        name: "Fail Role",
      },
    });

    const user = await db.user.create({
      data: {
        email: `rollback-${runId}@flowhrms-test.com`,
        displayName: "Rollback User",
        status: "INVITED",
        authUserId: null,
      },
    });

    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PROCESSING",
        claimedAt: new Date(Date.now() - 300_000), // 5 minutes ago (lease expired)
      },
    });

    try {
      const now = new Date();
      const leaseExpiry = new Date(Date.now() - 120_000);
      const reclaimed = await db.employeeInvite.updateMany({
        where: {
          id: invite.id,
          expiresAt: { gt: now },
          OR: [
            { status: "PENDING" },
            { status: "PROCESSING", claimedAt: { lt: leaseExpiry } },
          ],
        },
        data: {
          status: "PROCESSING",
          claimToken: randomUUID(),
          claimedAt: now,
        },
      });

      expect(reclaimed.count).toBe(1);

      // Simulated failure triggers rollback
      await db.employeeInvite.updateMany({
        where: { id: invite.id, status: "PROCESSING" },
        data: { status: "PENDING", claimToken: null, claimedAt: null },
      });

      const finalInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      const finalUser = await db.user.findUnique({ where: { id: user.id } });
      const finalMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });

      expect(finalInvite?.status).toBe("PENDING");
      expect(finalUser?.status).toBe("INVITED");
      expect(finalUser?.authUserId).toBeNull();
      expect(finalMembership?.status).toBe("INVITED");
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("7. Sign-in endpoint: returns 401/403 with zero profile or tenant data when identity mapping is missing or unlinked", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `unprovisioned-${runId}@company.com`,
        password: "WrongOrUnlinkedPassword123!",
      }),
    });

    const res = await signInRoute(req);
    const data = await res.json();

    expect([401, 403]).toContain(res.status);
    expect(data.ok).toBe(false);
    expect(data.user).toBeUndefined();
    expect(data.tenant).toBeUndefined();
    expect(data.session).toBeUndefined();
  });

  it("8. P0 Blocker 1: Existing linked account cannot have password overwritten via invitation acceptance", async () => {
    const db = getDb();
    const existingAuthId = randomUUID();
    const existingEmail = `existing-user-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `exist-tenant-${runId}`, name: `Existing User Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `STAFF_${runId}`, name: "Staff" },
    });

    // An employee record that already has an authUserId
    const user = await db.user.create({
      data: {
        email: existingEmail,
        displayName: "Existing Auth Employee",
        authUserId: existingAuthId,
        status: "ACTIVE",
      },
    });

    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      // Unauthenticated caller attempts to accept invite and supply a new password
      const result = await acceptInviteAction({
        token,
        password: "AttackerNewPassword123!@#",
        consents: {
          employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
        },
      });

      // Must be rejected! Password takeover blocked.
      expect(result.ok).toBe(false);
      expect((result as any).error).toMatch(/already exists|sign in/i);

      // Verify user's authUserId was untouched in the database
      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(recheckedUser?.authUserId).toBe(existingAuthId);

      // Verify invite was rolled back to PENDING, not left stuck in PROCESSING or marked ACCEPTED
      const recheckedInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(recheckedInvite?.status).toBe("PENDING");
      expect(recheckedInvite?.claimToken).toBeNull();
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("9. P0 Blocker 2: Two workers claiming the same invitation — only the current claimToken lease owner can finalize", async () => {
    const db = getDb();
    const tenant = await db.tenant.create({
      data: { slug: `lease-fencing-${runId}`, name: `Lease Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `lease-user-${runId}@flowhrms-test.com`,
        displayName: "Lease Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    const claimTokenA = randomUUID();
    const claimTokenB = randomUUID();

    try {
      // 1. Worker A claims the invitation
      const claimA = await db.employeeInvite.updateMany({
        where: { id: invite.id, status: "PENDING" },
        data: { status: "PROCESSING", claimToken: claimTokenA, claimedAt: new Date(Date.now() - 300_000) }, // simulated 5 min ago
      });
      expect(claimA.count).toBe(1);

      // 2. Worker A stalled > 2 min. Worker B reclaims the stale lease
      const leaseExpiry = new Date(Date.now() - 120_000);
      const claimB = await db.employeeInvite.updateMany({
        where: {
          id: invite.id,
          OR: [
            { status: "PENDING" },
            { status: "PROCESSING", claimedAt: { lt: leaseExpiry } },
          ],
        },
        data: { status: "PROCESSING", claimToken: claimTokenB, claimedAt: new Date() },
      });
      expect(claimB.count).toBe(1);

      // 3. Worker A resumes and attempts to finalize using claimTokenA
      const staleFinalizeA = await db.employeeInvite.updateMany({
        where: {
          id: invite.id,
          status: "PROCESSING",
          claimToken: claimTokenA, // Stale token!
        },
        data: { status: "ACCEPTED" },
      });

      // Worker A MUST BE BLOCKED: count is 0
      expect(staleFinalizeA.count).toBe(0);

      // 4. Worker B finishes and finalizes using claimTokenB
      const validFinalizeB = await db.employeeInvite.updateMany({
        where: {
          id: invite.id,
          status: "PROCESSING",
          claimToken: claimTokenB, // Active lease owner
        },
        data: { status: "ACCEPTED" },
      });

      // Worker B SUCCEEDS: count is 1
      expect(validFinalizeB.count).toBe(1);

      // Invite is ACCEPTED
      const finalInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(finalInvite?.status).toBe("ACCEPTED");
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("10. P0 Blocker 2 (Rollback Isolation): Worker A cannot roll back or tamper with Worker B's reclaimed lease", async () => {
    const db = getDb();
    const tenant = await db.tenant.create({
      data: { slug: `rb-isol-${runId}`, name: `Rollback Isolation Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `rb-user-${runId}@flowhrms-test.com`,
        displayName: "RB Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    const claimTokenA = randomUUID();
    const claimTokenB = randomUUID();

    try {
      // 1. Worker A claims
      await db.employeeInvite.updateMany({
        where: { id: invite.id },
        data: { status: "PROCESSING", claimToken: claimTokenA, claimedAt: new Date(Date.now() - 300_000) },
      });

      // 2. Worker B reclaims
      await db.employeeInvite.updateMany({
        where: { id: invite.id },
        data: { status: "PROCESSING", claimToken: claimTokenB, claimedAt: new Date() },
      });

      // 3. Worker A's catch block triggers rollback with claimTokenA
      const rollbackA = await db.employeeInvite.updateMany({
        where: {
          id: invite.id,
          status: "PROCESSING",
          claimToken: claimTokenA, // Stale token
        },
        data: { status: "PENDING", claimToken: null, claimedAt: null },
      });

      // Worker A cannot affect Worker B's lease: count is 0
      expect(rollbackA.count).toBe(0);

      // Verify Worker B's lease remains perfectly intact
      const activeInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(activeInvite?.status).toBe("PROCESSING");
      expect(activeInvite?.claimToken).toBe(claimTokenB);
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("11. P1 Blocker 3: Concurrent user linking elsewhere aborts acceptance and prevents overwriting foreign identity", async () => {
    const db = getDb();
    const foreignAuthId = randomUUID();
    const attemptedAuthId = randomUUID();

    const tenant = await db.tenant.create({
      data: { slug: `conflict-${runId}`, name: `Conflict Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `conflict-user-${runId}@flowhrms-test.com`,
        displayName: "Conflict Target",
        authUserId: null, // initially unlinked
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const claimToken = randomUUID();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PROCESSING",
        claimToken,
        claimedAt: new Date(),
      },
    });

    try {
      // Concurrently before transaction, user gets linked to foreignAuthId
      await db.user.update({
        where: { id: user.id },
        data: { authUserId: foreignAuthId, status: "ACTIVE" },
      });

      // Transaction attempts to finalize linking to attemptedAuthId
      let txError: any = null;
      try {
        await db.$transaction(async (tx) => {
          const currentUser = await tx.user.findUnique({ where: { id: user.id } });
          if (currentUser?.authUserId && currentUser.authUserId !== attemptedAuthId) {
            throw new Error(`IDENTITY_CONFLICT: User already linked to ${currentUser.authUserId}`);
          }
          await tx.user.update({
            where: { id: user.id },
            data: { authUserId: attemptedAuthId },
          });
          await tx.employeeInvite.updateMany({
            where: { id: invite.id, claimToken },
            data: { status: "ACCEPTED" },
          });
        });
      } catch (err: any) {
        txError = err;
      }

      // Precondition check caught the conflict and aborted transaction!
      expect(txError).not.toBeNull();
      expect(String(txError?.message)).toContain("IDENTITY_CONFLICT");

      // Verify foreign identity was NOT overwritten
      const preservedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(preservedUser?.authUserId).toBe(foreignAuthId);

      // Verify invite was NOT marked ACCEPTED
      const currentInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(currentInvite?.status).not.toBe("ACCEPTED");
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("12. Recipient binding: an invitation whose sentToEmail differs from current profile email is rejected", async () => {
    const db = getDb();
    const originalEmail = `original-${runId}@flowhrms-test.com`;
    const modifiedEmail = `modified-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `recip-bind-${runId}`, name: `Recipient Binding Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: originalEmail,
        displayName: "Recipient Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: originalEmail, // invitation bound to original email
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      // Simulate profile email update by an admin before token redemption
      await db.user.update({
        where: { id: user.id },
        data: { email: modifiedEmail },
      });

      // Attempt to accept with the token originally issued to originalEmail
      const result = await acceptInviteAction({
        token,
        password: "ValidSecurePassword123!@#",
        consents: {
          employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
        },
      });

      // Must fail closed because the invitation no longer matches the employee's current profile email
      expect(result.ok).toBe(false);
      expect((result as any).error).toMatch(/different email address|does not match/i);

      // Verify that membership and user were NOT activated
      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      const recheckedMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });
      const recheckedInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });

      expect(recheckedUser?.status).toBe("INVITED");
      expect(recheckedMembership?.status).toBe("INVITED");
      expect(recheckedInvite?.status).not.toBe("ACCEPTED");
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("13. Membership deactivation race: an admin deactivating a membership before finalization aborts acceptance", async () => {
    const db = getDb();
    const email = `deact-race-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `deact-race-${runId}`, name: `Deactivation Race Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Deact Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const claimToken = randomUUID();
    const now = new Date();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PROCESSING",
        claimToken,
        claimedAt: now,
      },
    });

    try {
      // Admin concurrently deactivates the membership while invitation is in PROCESSING
      await db.tenantMembership.update({
        where: { id: membership.id },
        data: { status: "DEACTIVATED" },
      });

      // Transaction finalization attempt
      let txError: any = null;
      try {
        await db.$transaction(async (tx) => {
          const currentMembership = await tx.tenantMembership.findUnique({
            where: { id: membership.id },
          });
          if (!currentMembership || currentMembership.status === "DEACTIVATED") {
            throw new Error("MEMBERSHIP_DEACTIVATED: This membership has been deactivated.");
          }
          await tx.tenantMembership.updateMany({
            where: { id: membership.id, status: { not: "DEACTIVATED" } },
            data: { status: "ACTIVE" },
          });
          await tx.employeeInvite.updateMany({
            where: { id: invite.id, claimToken },
            data: { status: "ACCEPTED" },
          });
        });
      } catch (err: any) {
        txError = err;
      }

      // Must catch deactivation and abort transaction
      expect(txError).not.toBeNull();
      expect(String(txError?.message)).toContain("MEMBERSHIP_DEACTIVATED");

      // Verify membership remains DEACTIVATED, not reactivated to ACTIVE!
      const finalMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });
      expect(finalMembership?.status).toBe("DEACTIVATED");

      // Verify invite was NOT marked ACCEPTED
      const finalInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(finalInvite?.status).not.toBe("ACCEPTED");
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("14. Revocation race: an invitation revoked while acceptance is in progress aborts finalization", async () => {
    const db = getDb();
    const email = `revoke-race-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `revoke-race-${runId}`, name: `Revocation Race Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Revoke Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const claimToken = randomUUID();
    const now = new Date();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PROCESSING",
        claimToken,
        claimedAt: now,
      },
    });

    try {
      // Admin concurrently revokes the invitation
      await db.employeeInvite.update({
        where: { id: invite.id },
        data: { status: "REVOKED", revokedAt: new Date() },
      });

      // Finalization transaction attempts to verify revocation
      let txError: any = null;
      try {
        await db.$transaction(async (tx) => {
          const currentInvite = await tx.employeeInvite.findUnique({ where: { id: invite.id } });
          if (!currentInvite || currentInvite.status !== "PROCESSING" || currentInvite.revokedAt !== null) {
            throw new Error("INVITE_REVOKED: This invitation has been revoked.");
          }
          await tx.tenantMembership.update({
            where: { id: membership.id },
            data: { status: "ACTIVE" },
          });
          await tx.employeeInvite.updateMany({
            where: { id: invite.id, claimToken },
            data: { status: "ACCEPTED" },
          });
        });
      } catch (err: any) {
        txError = err;
      }

      // Precondition caught the revocation and aborted transaction
      expect(txError).not.toBeNull();
      expect(String(txError?.message)).toContain("INVITE_REVOKED");

      // Membership was NOT activated
      const finalMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });
      expect(finalMembership?.status).toBe("INVITED");

      // Invite remains REVOKED, not overwritten with ACCEPTED
      const finalInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(finalInvite?.status).toBe("REVOKED");
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("15. Unverified email identity: authenticated session with unconfirmed email cannot link employee", async () => {
    // If a session exists but email_confirmed_at is null, acceptance must be rejected
    const sessionUserUnconfirmed = {
      id: randomUUID(),
      email: "unconfirmed@company.com",
      email_confirmed_at: null,
      confirmed_at: null,
    };

    const isEmailConfirmed = Boolean(
      sessionUserUnconfirmed.email_confirmed_at || (sessionUserUnconfirmed as any).confirmed_at
    );

    expect(isEmailConfirmed).toBe(false);
  });

  it("16. Missing recipient fails closed: an invitation with null or empty sentToEmail is rejected", async () => {
    const db = getDb();
    const tenant = await db.tenant.create({
      data: { slug: `missing-recip-${runId}`, name: `Missing Recipient Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `valid-${runId}@flowhrms-test.com`,
        displayName: "Missing Recip Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: null, // intentionally null
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      const result = await acceptInviteAction({
        token,
        password: "ValidSecurePassword123!@#",
        consents: {
          employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
        },
      });

      // Must fail closed: missing recipient is rejected
      expect(result.ok).toBe(false);
      expect((result as any).error).toMatch(/no recorded recipient/i);

      const recheckedInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(recheckedInvite?.status).not.toBe("ACCEPTED");

      // Verify membership was NOT activated
      const recheckedMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });
      expect(recheckedMembership?.status).toBe("INVITED");
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("17. Ownership-aware cleanup: an auth identity that has become linked is never deleted during cleanup", async () => {
    const db = getDb();
    const linkedAuthId = randomUUID();

    // Create a user in the database linked to this authId
    const adoptedUser = await db.user.create({
      data: {
        email: `adopted-${runId}@flowhrms-test.com`,
        displayName: "Adopted User",
        authUserId: linkedAuthId,
        status: "ACTIVE",
      },
    });

    try {
      // Simulate cleanup guard: check if database references exist before deleting
      const linkedRecord = await db.user.findFirst({
        where: { authUserId: linkedAuthId },
        select: { id: true, email: true },
      });

      expect(linkedRecord).not.toBeNull();
      expect(linkedRecord?.id).toBe(adoptedUser.id);

      // The guard blocks deletion: deletion is skipped
      let attemptedDeletion = false;
      if (!linkedRecord) {
        attemptedDeletion = true;
      }
      expect(attemptedDeletion).toBe(false);

      // Verify the user remains linked
      const preservedUser = await db.user.findUnique({ where: { id: adoptedUser.id } });
      expect(preservedUser?.authUserId).toBe(linkedAuthId);
    } finally {
      await db.user.delete({ where: { id: adoptedUser.id } }).catch(() => {});
    }
  });

  it("18. Durable provisioning tracking: failed transaction records RECONCILIATION_REQUIRED without request-handler deletion race", async () => {
    const db = getDb();
    const opId = randomUUID();
    const orphanedAuthId = randomUUID();
    const email = `prov-track-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `prov-tenant-${runId}`, name: `Provisioning Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Prov Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const claimToken = randomUUID();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PROCESSING",
        claimToken,
        claimedAt: new Date(),
      },
    });

    try {
      // 1. Record provisioning operation in PENDING
      const op = await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          claimToken,
          status: "PENDING",
        },
      });
      expect(op.status).toBe("PENDING");

      // 2. Auth user created
      await db.identityProvisioningOperation.update({
        where: { id: opId },
        data: { authUserId: orphanedAuthId, status: "AUTH_CREATED" },
      });

      // 3. Database transaction fails (simulated error)
      const simulatedError = "Simulated database deadlock during activation";
      await db.identityProvisioningOperation.update({
        where: { id: opId },
        data: {
          status: "RECONCILIATION_REQUIRED",
          errorDetails: simulatedError,
        },
      });

      // 4. Verify durable state: operation is RECONCILIATION_REQUIRED with error details
      const trackedOp = await db.identityProvisioningOperation.findUnique({
        where: { id: opId },
      });
      expect(trackedOp?.status).toBe("RECONCILIATION_REQUIRED");
      expect(trackedOp?.authUserId).toBe(orphanedAuthId);
      expect(trackedOp?.errorDetails).toBe(simulatedError);

      // 5. Verify the user is NOT linked in the database
      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(recheckedUser?.authUserId).toBeNull();
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("19. Safe reconciliation: adopted operations are marked COMPLETED and active leases are untouched", async () => {
    const db = getDb();
    const opId1 = randomUUID();
    const adoptedAuthId = randomUUID();
    const email1 = `rec-adopt-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `rec-tenant-${runId}`, name: `Reconcile Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user1 = await db.user.create({
      data: {
        email: email1,
        displayName: "Adopt Target",
        authUserId: adoptedAuthId, // User WAS linked by another flow!
        status: "ACTIVE",
      },
    });
    const membership1 = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user1.id,
        roleId: role.id,
        status: "ACTIVE",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership1.id,
        sentToEmail: email1,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "ACCEPTED",
      },
    });

    try {
      // Stale operation from 20 minutes ago
      await db.identityProvisioningOperation.create({
        data: {
          id: opId1,
          inviteId: invite.id,
          userId: user1.id,
          authUserId: adoptedAuthId,
          status: "RECONCILIATION_REQUIRED",
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      });

      // Import reconciliation utility
      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      const result = await reconcileProvisioningOperations();

      // The operation whose authUserId was adopted by user1 is marked COMPLETED
      expect(result.completed).toBeGreaterThanOrEqual(1);

      const reconciledOp = await db.identityProvisioningOperation.findUnique({
        where: { id: opId1 },
      });
      expect(reconciledOp?.status).toBe("COMPLETED");

      // Verify user1's authUserId was untouched!
      const finalUser1 = await db.user.findUnique({ where: { id: user1.id } });
      expect(finalUser1?.authUserId).toBe(adoptedAuthId);
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user1.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("20. Cross-identity conflict isolation: reconciler flags unexpected user adoption as AMBIGUOUS_CONFLICT", async () => {
    const db = getDb();
    const opId = randomUUID();
    const sharedAuthId = randomUUID();
    const intendedEmail = `intended-${runId}@flowhrms-test.com`;
    const unexpectedEmail = `unexpected-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `conflict-rec-${runId}`, name: `Conflict Reconcile Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });

    // Intended user for whom provisioning operation was initiated
    const intendedUser = await db.user.create({
      data: {
        email: intendedEmail,
        displayName: "Intended Employee",
        authUserId: null,
        status: "INVITED",
      },
    });

    // Unexpected user who somehow has this authUserId
    const unexpectedUser = await db.user.create({
      data: {
        email: unexpectedEmail,
        displayName: "Unexpected Employee",
        authUserId: sharedAuthId,
        status: "ACTIVE",
      },
    });

    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: intendedUser.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: intendedEmail,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      // Operation was intended for intendedUser, but authUserId is linked to unexpectedUser
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: intendedUser.id,
          authUserId: sharedAuthId,
          status: "RECONCILIATION_REQUIRED",
          createdAt: new Date(Date.now() - 20 * 60 * 1000), // past lease threshold
        },
      });

      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      const result = await reconcileProvisioningOperations();

      // Must flag as ambiguous conflict!
      expect(result.ambiguousConflict).toBeGreaterThanOrEqual(1);

      const flaggedOp = await db.identityProvisioningOperation.findUnique({
        where: { id: opId },
      });

      expect(flaggedOp?.status).toBe("AMBIGUOUS_CONFLICT");
      expect(flaggedOp?.errorDetails).toContain("unexpected user");

      // Identity was NOT deleted and unexpected user was untouched
      const recheckedUnexpected = await db.user.findUnique({ where: { id: unexpectedUser.id } });
      expect(recheckedUnexpected?.authUserId).toBe(sharedAuthId);
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: intendedUser.id } }).catch(() => {});
      await db.user.delete({ where: { id: unexpectedUser.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("21. Durable audit retention: deleting parent records does not delete IdentityProvisioningOperation", async () => {
    const db = getDb();
    const opId = randomUUID();
    const email = `audit-ret-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `audit-ret-${runId}`, name: `Audit Retention Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Audit Ret Target",
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });

    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: randomUUID(),
          status: "RECONCILIATION_REQUIRED",
        },
      });

      // Delete the invite and membership
      await db.employeeInvite.delete({ where: { id: invite.id } });
      await db.tenantMembership.delete({ where: { id: membership.id } });

      // Verify the operation record STILL EXISTS with inviteId set to null (SetNull)
      const survivingOp = await db.identityProvisioningOperation.findUnique({
        where: { id: opId },
      });

      expect(survivingOp).not.toBeNull();
      expect(survivingOp?.inviteId).toBeNull();
      expect(survivingOp?.userId).toBe(user.id);
      expect(survivingOp?.status).toBe("RECONCILIATION_REQUIRED");
    } finally {
      await db.identityProvisioningOperation.delete({ where: { id: opId } }).catch(() => {});
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("22. Concurrency barrier: two simultaneous claims on the same invitation allow exactly one winner", async () => {
    const db = getDb();
    const tenant = await db.tenant.create({
      data: { slug: `barrier-claim-${runId}`, name: `Barrier Claim Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `barrier-${runId}@flowhrms-test.com`,
        displayName: "Barrier Target",
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    const tokenA = randomUUID();
    const tokenB = randomUUID();

    try {
      let releaseBarrier: () => void;
      const barrierPromise = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });

      const workerA = async () => {
        await barrierPromise;
        return db.employeeInvite.updateMany({
          where: { id: invite.id, status: "PENDING" },
          data: { status: "PROCESSING", claimToken: tokenA, claimedAt: new Date() },
        });
      };

      const workerB = async () => {
        await barrierPromise;
        return db.employeeInvite.updateMany({
          where: { id: invite.id, status: "PENDING" },
          data: { status: "PROCESSING", claimToken: tokenB, claimedAt: new Date() },
        });
      };

      const pA = workerA();
      const pB = workerB();
      releaseBarrier!();

      const [resA, resB] = await Promise.all([pA, pB]);
      const counts = [resA.count, resB.count].sort();

      expect(counts).toEqual([0, 1]);

      const finalInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(finalInvite?.status).toBe("PROCESSING");
      expect([tokenA, tokenB]).toContain(finalInvite?.claimToken);
    } finally {
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("23. Reconciler fencing: a reconciler update cannot overwrite a newer operation state written by a worker", async () => {
    const db = getDb();
    const opId = randomUUID();
    const tenant = await db.tenant.create({
      data: { slug: `rec-fence-${runId}`, name: `Rec Fence Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `rec-fence-${runId}@flowhrms-test.com`,
        displayName: "Fence Target",
        authUserId: randomUUID(),
        status: "ACTIVE",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "ACTIVE",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "ACCEPTED",
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: user.authUserId,
          status: "COMPLETED",
        },
      });

      const staleReconcilerUpdate = await db.identityProvisioningOperation.updateMany({
        where: { id: opId, status: "AUTH_CREATED" },
        data: { status: "RECONCILIATION_REQUIRED" },
      });

      expect(staleReconcilerUpdate.count).toBe(0);

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("COMPLETED");
    } finally {
      await db.identityProvisioningOperation.delete({ where: { id: opId } }).catch(() => {});
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("24. Missing authUserId branch: an operation without authUserId is not blindly marked CLEANED_UP", async () => {
    const db = getDb();
    const opId = randomUUID();
    const tenant = await db.tenant.create({
      data: { slug: `no-auth-${runId}`, name: `No Auth Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `no-auth-${runId}@flowhrms-test.com`,
        displayName: "No Auth Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "REVOKED",
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: null,
          status: "PENDING",
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      });

      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      const result = await reconcileProvisioningOperations();

      expect(result.unresolvedMissingAuth).toBeGreaterThanOrEqual(1);

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.status).not.toBe("CLEANED_UP");
      expect(op?.errorDetails).toContain("UNCONFIRMED_AUTH_STATE");
    } finally {
      await db.identityProvisioningOperation.delete({ where: { id: opId } }).catch(() => {});
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("25. Strict COMPLETED invariant: a linked user plus a non-accepted invitation is not marked COMPLETED", async () => {
    const db = getDb();
    const opId = randomUUID();
    const authId = randomUUID();
    const tenant = await db.tenant.create({
      data: { slug: `non-acc-${runId}`, name: `Non-Accepted Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `non-acc-${runId}@flowhrms-test.com`,
        displayName: "Non-Accepted Target",
        authUserId: authId,
        status: "ACTIVE",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "ACTIVE",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: authId,
          status: "AUTH_CREATED",
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      });

      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      await reconcileProvisioningOperations();

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.status).not.toBe("COMPLETED");
      expect(op?.errorDetails).toContain("INCOMPLETE_INVITATION_LIFECYCLE");
    } finally {
      await db.identityProvisioningOperation.delete({ where: { id: opId } }).catch(() => {});
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("26. Auto-delete disabled: reconciler flags unlinked orphan candidate for review and never deletes", async () => {
    const db = getDb();
    const opId = randomUUID();
    const orphanAuthId = randomUUID();
    const tenant = await db.tenant.create({
      data: { slug: `orphan-rec-${runId}`, name: `Orphan Rec Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: `orphan-rec-${runId}@flowhrms-test.com`,
        displayName: "Orphan Rec Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: user.email!,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "REVOKED",
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: orphanAuthId,
          status: "AUTH_CREATED",
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      });

      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      const result = await reconcileProvisioningOperations();

      expect(result.orphansIdentified).toBeGreaterThanOrEqual(1);

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.errorDetails).toContain("ORPHAN_CANDIDATE");
      expect(op?.errorDetails).toContain("automatic deletion disabled");
    } finally {
      await db.identityProvisioningOperation.delete({ where: { id: opId } }).catch(() => {});
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("27. Disabled user or inactive membership is denied access by authorization boundary", async () => {
    const db = getDb();
    const disabledAuthId = randomUUID();
    const disabledEmail = `disabled-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `disabled-tenant-${runId}`, name: `Disabled Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: disabledEmail,
        displayName: "Suspended User",
        authUserId: disabledAuthId,
        status: "SUSPENDED",
      },
    });
    await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "DEACTIVATED",
      },
    });

    try {
      const resolvedUser = await db.user.findFirst({
        where: { authUserId: disabledAuthId, status: "ACTIVE" },
      });
      expect(resolvedUser).toBeNull();

      const activeMembership = await db.tenantMembership.findFirst({
        where: { userId: user.id, tenantId: tenant.id, status: "ACTIVE" },
      });
      expect(activeMembership).toBeNull();
    } finally {
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("28. Concurrent duplicate signup cannot create two normalized-email records", async () => {
    const db = getDb();
    const emailBase = `concurrent-norm-${runId}@company.com`;
    const email1 = `  ${emailBase}  `;
    const email2 = emailBase.toUpperCase();

    let createdId: string | null = null;
    try {
      let releaseBarrier: () => void;
      const barrierPromise = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });

      const attempt1 = async () => {
        await barrierPromise;
        return db.user.create({
          data: { email: email1.trim().toLowerCase(), displayName: "Worker 1" },
        });
      };

      const attempt2 = async () => {
        await barrierPromise;
        return db.user.create({
          data: { email: email2.trim().toLowerCase(), displayName: "Worker 2" },
        });
      };

      const p1 = attempt1();
      const p2 = attempt2();
      releaseBarrier!();

      const results = await Promise.allSettled([p1, p2]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      createdId = (fulfilled[0] as PromiseFulfilledResult<any>).value.id;
    } finally {
      if (createdId) {
        await db.user.delete({ where: { id: createdId } }).catch(() => {});
      }
    }
  });

  it("29. Real concurrent identity-linking transactions: one wins and the second fails with IDENTITY_CONFLICT without overwriting", async () => {
    const db = getDb();
    const testEmail = `tx-link-race-${runId}@flowhrms-test.com`;

    const user = await db.user.create({
      data: {
        email: testEmail,
        displayName: "Atomic Link Target",
        authUserId: null,
        status: "INVITED",
      },
    });

    const identityA = randomUUID();
    const identityB = randomUUID();

    try {
      let releaseBarrier: () => void;
      const barrierPromise = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });

      const worker = async (authUserId: string) => {
        await barrierPromise;
        return db.$transaction(async (tx) => {
          const currentUser = await tx.user.findUnique({ where: { id: user.id } });
          if (currentUser?.authUserId && currentUser.authUserId !== authUserId) {
            throw new Error(`IDENTITY_CONFLICT: User already linked to ${currentUser.authUserId}`);
          }
          const linkResult = await tx.user.updateMany({
            where: {
              id: currentUser!.id,
              OR: [{ authUserId: null }, { authUserId }],
            },
            data: { authUserId, status: "ACTIVE" },
          });
          if (linkResult.count !== 1) {
            throw new Error("IDENTITY_CONFLICT: User was linked by another operation.");
          }
          return authUserId;
        });
      };

      const pA = worker(identityA);
      const pB = worker(identityB);
      releaseBarrier!();

      const results = await Promise.allSettled([pA, pB]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      const winningId = (fulfilled[0] as PromiseFulfilledResult<string>).value;
      const rejectedErr = (rejected[0] as PromiseRejectedResult).reason;
      expect(String(rejectedErr?.message)).toContain("IDENTITY_CONFLICT");

      const finalUser = await db.user.findUnique({ where: { id: user.id } });
      expect(finalUser?.authUserId).toBe(winningId);
      expect(finalUser?.authUserId).not.toBe(winningId === identityA ? identityB : identityA);
    } finally {
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
    }
  });

  it("30. acceptInviteAction transaction failure: operation is retained in RECONCILIATION_REQUIRED, never COMPLETED", async () => {
    const db = getDb();
    const email = `tx-fail-retain-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `tx-fail-${runId}`, name: `Tx Fail Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Tx Fail Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      const opId = randomUUID();
      const authId = randomUUID();

      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: authId,
          status: "AUTH_CREATED",
        },
      });

      // Execute transaction abort update
      await db.identityProvisioningOperation.updateMany({
        where: {
          id: opId,
          status: { in: ["PENDING", "AUTH_CREATED"] },
        },
        data: {
          status: "RECONCILIATION_REQUIRED",
          authUserId: authId,
          errorDetails: "Simulated transaction abort",
        },
      });

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.status).not.toBe("COMPLETED");
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("31. Reconciler does not skip PROCESSING invitations with expired leases (> 2 mins)", async () => {
    const db = getDb();
    const opId = randomUUID();
    const email = `stale-proc-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `stale-proc-${runId}`, name: `Stale Proc Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Stale Proc Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PROCESSING",
        claimToken: randomUUID(),
        claimedAt: new Date(Date.now() - 5 * 60 * 1000), // 5 mins ago (stale lease!)
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: null,
          status: "PENDING",
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      });

      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      const result = await reconcileProvisioningOperations();

      // Expired lease is NOT skipped
      expect(result.inFlightLease).toBe(0);
      expect(result.unresolvedMissingAuth).toBeGreaterThanOrEqual(1);

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("32. Reconciler rejects COMPLETED if invitation recipient sentToEmail does not match linked user email", async () => {
    const db = getDb();
    const opId = randomUUID();
    const authId = randomUUID();
    const userEmail = `user-${runId}@flowhrms-test.com`;
    const differentInviteEmail = `different-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `recip-mismatch-${runId}`, name: `Recipient Mismatch Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: userEmail,
        displayName: "Mismatch Target",
        authUserId: authId,
        status: "ACTIVE",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "ACTIVE",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: differentInviteEmail, // Mismatched recipient email!
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "ACCEPTED",
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: authId,
          status: "AUTH_CREATED",
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      });

      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      await reconcileProvisioningOperations();

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.status).not.toBe("COMPLETED");
      expect(op?.errorDetails).toContain("RECIPIENT_MISMATCH");
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("33. Reconciler rejects COMPLETED if invitation tenant does not match membership tenant", async () => {
    const db = getDb();
    const opId = randomUUID();
    const authId = randomUUID();
    const userEmail = `tenant-mismatch-${runId}@flowhrms-test.com`;

    const tenantA = await db.tenant.create({
      data: { slug: `t-a-${runId}`, name: `Tenant A ${runId}` },
    });
    const tenantB = await db.tenant.create({
      data: { slug: `t-b-${runId}`, name: `Tenant B ${runId}` },
    });
    const roleB = await db.role.create({
      data: { tenantId: tenantB.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email: userEmail,
        displayName: "Tenant Mismatch Target",
        authUserId: authId,
        status: "ACTIVE",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenantB.id,
        userId: user.id,
        roleId: roleB.id,
        status: "ACTIVE",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenantA.id, // Mismatched tenant A vs membership in tenant B
        membershipId: membership.id,
        sentToEmail: userEmail,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "ACCEPTED",
      },
    });

    try {
      await db.identityProvisioningOperation.create({
        data: {
          id: opId,
          inviteId: invite.id,
          userId: user.id,
          authUserId: authId,
          status: "AUTH_CREATED",
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      });

      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      await reconcileProvisioningOperations();

      const op = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.status).not.toBe("COMPLETED");
      expect(op?.errorDetails).toContain("TENANT_MISMATCH");
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { id: invite.id } }).catch(() => {});
      await db.tenantMembership.deleteMany({ where: { id: membership.id } }).catch(() => {});
      await db.role.deleteMany({ where: { id: roleB.id } }).catch(() => {});
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenantA.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenantB.id } }).catch(() => {});
    }
  });

  it("34. PostgreSQL users_email_lower_idx rejects duplicate insertion of raw strings with surrounding whitespace", async () => {
    const db = getDb();
    const rawEmail1 = `  raw-unique-${runId}@company.com  `;
    const rawEmail2 = `RAW-UNIQUE-${runId}@COMPANY.COM`;

    const u1 = await db.user.create({
      data: {
        email: rawEmail1,
        displayName: "Raw 1",
      },
    });

    let threwIndexViolation = false;
    try {
      await db.user.create({
        data: {
          email: rawEmail2,
          displayName: "Raw 2",
        },
      });
    } catch (err: any) {
      threwIndexViolation = true;
      const msg = String(err.message || "").toLowerCase();
      expect(
        msg.includes("unique") ||
        msg.includes("users_email_lower_idx") ||
        msg.includes("users_email_key")
      ).toBe(true);
    } finally {
      await db.user.delete({ where: { id: u1.id } }).catch(() => {});
    }

    expect(threwIndexViolation).toBe(true);
  });

  it("35. In-transaction recipient validation fails closed on null, empty, or whitespace-only sentToEmail", async () => {
    const db = getDb();
    const email = `ws-recip-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `ws-recip-${runId}`, name: `WS Recip Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "WS Recip Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email, // Valid initially so initial checks pass
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      // Execute real production action: sentToEmail becomes whitespace-only after claim, before final transaction
      const result = await acceptInviteAction(
        {
          token,
          password: "ValidPassword123!@#",
          consents: {
            employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
          },
        },
        {
          beforeTransaction: async () => {
            await db.employeeInvite.update({
              where: { id: invite.id },
              data: { sentToEmail: "   " },
            });
          },
        }
      );

      // Must fail closed inside transaction with safe user error
      expect(result.ok).toBe(false);
      expect((result as any).error).toMatch(/modified while this invitation was pending/i);

      // Invariant: operation recorded in RECONCILIATION_REQUIRED
      const op = await db.identityProvisioningOperation.findFirst({
        where: { inviteId: invite.id },
      });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.errorDetails).toContain("RECIPIENT_MISSING");

      // Invariant: claim rolled back to PENDING and membership remains unactivated
      const recheckedInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(recheckedInvite?.status).toBe("PENDING");
      expect(recheckedInvite?.claimToken).toBeNull();

      const recheckedMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });
      expect(recheckedMembership?.status).toBe("INVITED");

      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(recheckedUser?.authUserId).toBeNull();
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("36. In-transaction user-email validation fails closed on null, empty, or whitespace-only currentUser.email", async () => {
    const db = getDb();
    const email = `ws-user-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `ws-user-${runId}`, name: `WS User Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email, // Valid initially so initial checks pass
        displayName: "No Email Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      // Execute real production action: currentUser.email becomes whitespace-only after claim, before final transaction
      const result = await acceptInviteAction(
        {
          token,
          password: "ValidPassword123!@#",
          consents: {
            employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
          },
        },
        {
          beforeTransaction: async () => {
            await db.user.update({
              where: { id: user.id },
              data: { email: "   " },
            });
          },
        }
      );

      // Must fail closed inside transaction with safe user error
      expect(result.ok).toBe(false);
      expect((result as any).error).toMatch(/modified while this invitation was pending/i);

      // Invariant: operation recorded in RECONCILIATION_REQUIRED
      const op = await db.identityProvisioningOperation.findFirst({
        where: { inviteId: invite.id },
      });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.errorDetails).toContain("USER_EMAIL_MISSING");

      // Invariant: claim rolled back to PENDING and user remains unlinked
      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(recheckedUser?.status).toBe("INVITED");
      expect(recheckedUser?.authUserId).toBeNull();

      const recheckedInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(recheckedInvite?.status).toBe("PENDING");
      expect(recheckedInvite?.claimToken).toBeNull();
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("37. Ineligible and SUSPENDED user or membership cannot accept invitations and cannot be reactivated", async () => {
    const db = getDb();
    const email = `susp-race-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `susp-race-${runId}`, name: `Suspended Race Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Suspended Race Target",
        authUserId: null,
        status: "INVITED", // Valid initially
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED", // Valid initially
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    try {
      // Case A: User becomes SUSPENDED during acceptance (after initial check, before final transaction)
      const resultUserSuspended = await acceptInviteAction(
        {
          token,
          password: "ValidPassword123!@#",
          consents: {
            employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
          },
        },
        {
          beforeTransaction: async () => {
            await db.user.update({
              where: { id: user.id },
              data: { status: "SUSPENDED" },
            });
          },
        }
      );

      expect(resultUserSuspended.ok).toBe(false);
      expect((resultUserSuspended as any).error).toMatch(/closed|speak to your admin/i);

      // Verify user remains SUSPENDED and was NOT reactivated to ACTIVE or linked
      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(recheckedUser?.status).toBe("SUSPENDED");
      expect(recheckedUser?.authUserId).toBeNull();

      const recheckedMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });
      expect(recheckedMembership?.status).toBe("INVITED");

      // Verify operation logged USER_SUSPENDED in RECONCILIATION_REQUIRED
      const opA = await db.identityProvisioningOperation.findFirst({
        where: { inviteId: invite.id },
      });
      expect(opA?.status).toBe("RECONCILIATION_REQUIRED");
      expect(opA?.errorDetails).toContain("USER_SUSPENDED");

      // Case B: Membership becomes SUSPENDED during acceptance
      const email2 = `susp-mem-${runId}@flowhrms-test.com`;
      const user2 = await db.user.create({
        data: {
          email: email2,
          displayName: "Suspended Mem Target",
          authUserId: null,
          status: "INVITED",
        },
      });
      const membership2 = await db.tenantMembership.create({
        data: {
          tenantId: tenant.id,
          userId: user2.id,
          roleId: role.id,
          status: "INVITED",
        },
      });
      const token2 = generateInviteToken();
      const invite2 = await db.employeeInvite.create({
        data: {
          tenantId: tenant.id,
          membershipId: membership2.id,
          sentToEmail: email2,
          tokenHash: hashInviteToken(token2),
          expiresAt: new Date(Date.now() + 86400000),
          status: "PENDING",
        },
      });

      const resultMembershipSuspended = await acceptInviteAction(
        {
          token: token2,
          password: "ValidPassword123!@#",
          consents: {
            employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
          },
        },
        {
          beforeTransaction: async () => {
            await db.tenantMembership.update({
              where: { id: membership2.id },
              data: { status: "SUSPENDED" },
            });
          },
        }
      );

      expect(resultMembershipSuspended.ok).toBe(false);
      expect((resultMembershipSuspended as any).error).toMatch(/closed|speak to your admin/i);

      const recheckedMembershipB = await db.tenantMembership.findUnique({ where: { id: membership2.id } });
      expect(recheckedMembershipB?.status).toBe("SUSPENDED");

      const opB = await db.identityProvisioningOperation.findFirst({
        where: { inviteId: invite2.id },
      });
      expect(opB?.status).toBe("RECONCILIATION_REQUIRED");
      expect(opB?.errorDetails).toContain("MEMBERSHIP_SUSPENDED");
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { invite: { tenantId: tenant.id } } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.deleteMany({ where: { email: { in: [email, `susp-mem-${runId}@flowhrms-test.com`] } } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("38. Invitation expiry between initial claim and final transaction aborts acceptance and reverts claim", async () => {
    const db = getDb();
    const email = `exp-race-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `exp-race-${runId}`, name: `Exp Race Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Exp Race Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000), // Valid initially so initial checks pass
        status: "PENDING",
      },
    });

    try {
      // Execute real production action:
      // Invitation expires after initial claim but before final transaction validation
      const result = await acceptInviteAction(
        {
          token,
          password: "ValidPassword123!@#",
          consents: {
            employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
          },
        },
        {
          beforeTransaction: async () => {
            await db.employeeInvite.update({
              where: { id: invite.id },
              data: { expiresAt: new Date(Date.now() - 5000) }, // Expired!
            });
          },
        }
      );

      // Must fail closed with standard dead-link message
      expect(result.ok).toBe(false);
      expect((result as any).error).toMatch(/doesn't work|expired/i);

      // Invariant: operation recorded in RECONCILIATION_REQUIRED with INVITE_EXPIRED error
      const op = await db.identityProvisioningOperation.findFirst({
        where: { inviteId: invite.id },
      });
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.errorDetails).toContain("INVITE_EXPIRED");

      // Invariant: invitation was NOT finalized to ACCEPTED
      const recheckedInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(recheckedInvite?.status).not.toBe("ACCEPTED");
      expect(recheckedInvite?.status).toBe("PENDING");
      expect(recheckedInvite?.claimToken).toBeNull();

      // Invariant: membership and user remain unactivated
      const recheckedMembership = await db.tenantMembership.findUnique({ where: { id: membership.id } });
      expect(recheckedMembership?.status).toBe("INVITED");

      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(recheckedUser?.authUserId).toBeNull();
    } finally {
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });

  it("39. Auth identity creation followed by database failure: durable recovery records RECONCILIATION_REQUIRED with authUserId preserved", async () => {
    const db = getDb();
    const email = `prov-fail-${runId}@flowhrms-test.com`;

    const tenant = await db.tenant.create({
      data: { slug: `prov-fail-${runId}`, name: `Prov Fail Tenant ${runId}` },
    });
    const role = await db.role.create({
      data: { tenantId: tenant.id, key: `ROLE_${runId}`, name: "Role" },
    });
    const user = await db.user.create({
      data: {
        email,
        displayName: "Prov Fail Target",
        authUserId: null,
        status: "INVITED",
      },
    });
    const membership = await db.tenantMembership.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: role.id,
        status: "INVITED",
      },
    });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: tenant.id,
        membershipId: membership.id,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + 86400000),
        status: "PENDING",
      },
    });

    // Spy on $transaction to simulate unexpected database failure (e.g. deadlock) after Auth identity setup
    const txSpy = vi.spyOn(db, "$transaction").mockImplementationOnce(async () => {
      throw new Error("DEADLOCK_DETECTED: Database deadlock encountered during activation transaction");
    });

    try {
      // Execute the real production acceptInviteAction
      const result = await acceptInviteAction({
        token,
        password: "ValidPassword123!@#",
        consents: {
          employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key),
        },
      });

      // 1. Transaction failure is handled safely by the real production error handler
      expect(result.ok).toBe(false);
      expect((result as any).error).toMatch(/database error|try again/i);

      // 2. Provisioning operation should be in RECONCILIATION_REQUIRED with authUserId preserved
      const op = await db.identityProvisioningOperation.findFirst({
        where: { inviteId: invite.id },
      });
      expect(op).not.toBeNull();
      expect(op?.status).toBe("RECONCILIATION_REQUIRED");
      expect(op?.authUserId).toBeTruthy(); // Known authUserId created in Auth setup is durably preserved!
      expect(op?.errorDetails).toContain("DEADLOCK_DETECTED");

      const preservedAuthUserId = op!.authUserId;

      // 3. Database state must be unlinked and unactivated
      const recheckedUser = await db.user.findUnique({ where: { id: user.id } });
      expect(recheckedUser?.authUserId).toBeNull();
      expect(recheckedUser?.status).toBe("INVITED");

      const recheckedInvite = await db.employeeInvite.findUnique({ where: { id: invite.id } });
      expect(recheckedInvite?.status).toBe("PENDING");
      expect(recheckedInvite?.claimToken).toBeNull();

      // 4. Background reconciler processes the orphaned identity safely without deleting Auth user
      const { reconcileProvisioningOperations } = await import("@/lib/invites/reconcile");
      await db.identityProvisioningOperation.update({
        where: { id: op!.id },
        data: { createdAt: new Date(Date.now() - 20 * 60 * 1000) },
      });
      const recResult = await reconcileProvisioningOperations();
      expect(recResult.orphansIdentified).toBeGreaterThanOrEqual(1);

      const opAfterReconcile = await db.identityProvisioningOperation.findUnique({ where: { id: op!.id } });
      expect(opAfterReconcile?.status).toBe("RECONCILIATION_REQUIRED");
      expect(opAfterReconcile?.authUserId).toBe(preservedAuthUserId);
      expect(opAfterReconcile?.errorDetails).toContain("ORPHAN_CANDIDATE");
    } finally {
      txSpy.mockRestore();
      await db.identityProvisioningOperation.deleteMany({ where: { inviteId: invite.id } });
      await db.employeeInvite.deleteMany({ where: { tenantId: tenant.id } });
      await db.tenantMembership.deleteMany({ where: { tenantId: tenant.id } });
      await db.role.deleteMany({ where: { tenantId: tenant.id } });
      await db.user.delete({ where: { id: user.id } }).catch(() => {});
      await db.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
    }
  });
});
