/**
 * The provisioning reconciler (lib/invites/reconcile.ts) — its decisions,
 * without a database.
 *
 * reconcileProvisioningOperations() looks at EVERY stale operation in the
 * table, so it must never be run against the production database from a
 * test. Here the four queries it makes are answered from an in-memory
 * stand-in instead, which is enough to prove each rule:
 *
 * - COMPLETED only when every invariant holds (linked to the intended
 *   user, invitation ACCEPTED, recipient matches, membership ACTIVE and in
 *   the invitation's company, user ACTIVE);
 * - a sign-in id linked to a DIFFERENT user -> AMBIGUOUS_CONFLICT, nobody
 *   touched;
 * - no recorded sign-in id is never "cleaned up": it stays
 *   RECONCILIATION_REQUIRED (UNCONFIRMED_AUTH_STATE / MISSING_PARENT_RECORD),
 *   or AMBIGUOUS_CONFLICT if the user got linked anyway;
 * - an unlinked sign-in id is an ORPHAN_CANDIDATE, never deleted;
 * - a live lease (< 2 min) is skipped, a stale one is reconciled;
 * - every write is conditional on the status it read (fencing).
 *
 * The database-backed version is in auth-identity-boundary-integration
 * (gated: it must only ever run against a disposable database).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Status = "PENDING" | "AUTH_CREATED" | "COMPLETED" | "RECONCILIATION_REQUIRED" | "AMBIGUOUS_CONFLICT" | "CLEANED_UP";

interface FakeUser { id: string; email: string | null; authUserId: string | null; status: string }
interface FakeMembership { id: string; tenantId: string; userId: string; status: string }
interface FakeInvite {
  id: string;
  tenantId: string;
  membershipId: string;
  sentToEmail: string | null;
  status: string;
  claimedAt: Date | null;
}
interface FakeOp {
  id: string;
  inviteId: string | null;
  userId: string | null;
  authUserId: string | null;
  status: Status;
  errorDetails: string | null;
  createdAt: Date;
}

const fake = vi.hoisted(() => ({
  users: [] as FakeUser[],
  memberships: [] as FakeMembership[],
  invites: [] as FakeInvite[],
  ops: [] as FakeOp[],
  /** Runs just before an operation update, to simulate a concurrent worker. */
  beforeUpdate: null as null | ((opId: string) => void),
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    identityProvisioningOperation: {
      findMany: async ({ where }: { where: { status: { in: string[] }; createdAt: { lt: Date } } }) =>
        fake.ops
          .filter((op) => where.status.in.includes(op.status) && op.createdAt < where.createdAt.lt)
          .map((op) => {
            const invite = fake.invites.find((i) => i.id === op.inviteId) ?? null;
            const membership = invite ? fake.memberships.find((m) => m.id === invite.membershipId) ?? null : null;
            return {
              ...op,
              invite: invite
                ? {
                    ...invite,
                    membership: membership
                      ? { ...membership, user: fake.users.find((u) => u.id === membership.userId) ?? null }
                      : null,
                  }
                : null,
              user: fake.users.find((u) => u.id === op.userId) ?? null,
            };
          }),
      updateMany: async ({ where, data }: { where: { id: string; status: Status }; data: Partial<FakeOp> }) => {
        fake.beforeUpdate?.(where.id);
        const op = fake.ops.find((o) => o.id === where.id && o.status === where.status);
        if (!op) return { count: 0 };
        Object.assign(op, data);
        return { count: 1 };
      },
    },
    employeeInvite: {
      findUnique: async ({ where }: { where: { id: string } }) => fake.invites.find((i) => i.id === where.id) ?? null,
    },
    user: {
      findFirst: async ({ where }: { where: { authUserId: string } }) =>
        fake.users.find((u) => u.authUserId === where.authUserId) ?? null,
    },
  }),
}));

import { reconcileProvisioningOperations } from "@/lib/invites/reconcile";

const STALE = () => new Date(Date.now() - 20 * 60 * 1000);
let n = 0;
const id = (p: string) => `${p}-${(n += 1)}`;

/** A user, their membership and an invitation, in one company. */
function scenario(opts: {
  userAuth?: string | null;
  userStatus?: string;
  email?: string;
  inviteStatus?: string;
  sentToEmail?: string | null;
  membershipStatus?: string;
  inviteTenant?: string;
  claimedAt?: Date | null;
}) {
  const user: FakeUser = {
    id: id("user"),
    email: opts.email ?? "person@example.invalid",
    authUserId: opts.userAuth ?? null,
    status: opts.userStatus ?? "ACTIVE",
  };
  const membership: FakeMembership = { id: id("mem"), tenantId: "tenant-a", userId: user.id, status: opts.membershipStatus ?? "ACTIVE" };
  const invite: FakeInvite = {
    id: id("inv"),
    tenantId: opts.inviteTenant ?? "tenant-a",
    membershipId: membership.id,
    sentToEmail: opts.sentToEmail === undefined ? user.email : opts.sentToEmail,
    status: opts.inviteStatus ?? "ACCEPTED",
    claimedAt: opts.claimedAt ?? null,
  };
  fake.users.push(user);
  fake.memberships.push(membership);
  fake.invites.push(invite);
  return { user, membership, invite };
}

function op(fields: Partial<FakeOp> & { status: Status }): FakeOp {
  const o: FakeOp = {
    id: id("op"),
    inviteId: null,
    userId: null,
    authUserId: null,
    errorDetails: null,
    createdAt: STALE(),
    ...fields,
  };
  fake.ops.push(o);
  return o;
}

describe("reconcileProvisioningOperations (no database)", () => {
  beforeEach(() => {
    fake.users.length = 0;
    fake.memberships.length = 0;
    fake.invites.length = 0;
    fake.ops.length = 0;
    fake.beforeUpdate = null;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("marks an operation COMPLETED only when every invariant holds, and leaves the user as it was", async () => {
    const { user, invite } = scenario({ userAuth: "auth-1" });
    const o = op({ inviteId: invite.id, userId: user.id, authUserId: "auth-1", status: "RECONCILIATION_REQUIRED" });
    const result = await reconcileProvisioningOperations();
    expect(result.completed).toBe(1);
    expect(o.status).toBe("COMPLETED");
    expect(o.errorDetails).toBeNull();
    expect(user.authUserId).toBe("auth-1");
  });

  it("flags a sign-in id linked to a different user as AMBIGUOUS_CONFLICT and touches nobody", async () => {
    const { user: intended, invite } = scenario({ userAuth: null, userStatus: "INVITED", inviteStatus: "PENDING" });
    const other: FakeUser = { id: id("user"), email: "other@example.invalid", authUserId: "shared", status: "ACTIVE" };
    fake.users.push(other);
    const o = op({ inviteId: invite.id, userId: intended.id, authUserId: "shared", status: "RECONCILIATION_REQUIRED" });
    const result = await reconcileProvisioningOperations();
    expect(result.ambiguousConflict).toBe(1);
    expect(o.status).toBe("AMBIGUOUS_CONFLICT");
    expect(o.errorDetails).toContain("unexpected user");
    expect(other.authUserId).toBe("shared");
    expect(intended.authUserId).toBeNull();
  });

  it("never marks an operation without a sign-in id CLEANED_UP", async () => {
    const { user, invite } = scenario({ userAuth: null, userStatus: "INVITED", inviteStatus: "REVOKED" });
    const o = op({ inviteId: invite.id, userId: user.id, status: "PENDING" });
    const result = await reconcileProvisioningOperations();
    expect(result.unresolvedMissingAuth).toBe(1);
    expect(o.status).toBe("RECONCILIATION_REQUIRED");
    expect(o.errorDetails).toContain("UNCONFIRMED_AUTH_STATE");
  });

  it("keeps an operation whose invitation or user is gone for review (MISSING_PARENT_RECORD)", async () => {
    const o = op({ inviteId: null, userId: null, status: "PENDING" });
    const result = await reconcileProvisioningOperations();
    expect(result.unresolvedMissingAuth).toBe(1);
    expect(o.status).toBe("RECONCILIATION_REQUIRED");
    expect(o.errorDetails).toContain("MISSING_PARENT_RECORD");
  });

  it("flags a user linked without a recorded sign-in id as AMBIGUOUS_CONFLICT", async () => {
    const { user, invite } = scenario({ userAuth: "linked-elsewhere" });
    const o = op({ inviteId: invite.id, userId: user.id, status: "AUTH_CREATED" });
    const result = await reconcileProvisioningOperations();
    expect(result.ambiguousConflict).toBe(1);
    expect(o.status).toBe("AMBIGUOUS_CONFLICT");
    expect(o.errorDetails).toContain("UNCONFIRMED_AUTH_LINK");
  });

  it("does not complete a linked user whose invitation is not ACCEPTED", async () => {
    const { user, invite } = scenario({ userAuth: "auth-2", inviteStatus: "PENDING" });
    const o = op({ inviteId: invite.id, userId: user.id, authUserId: "auth-2", status: "AUTH_CREATED" });
    await reconcileProvisioningOperations();
    expect(o.status).toBe("RECONCILIATION_REQUIRED");
    expect(o.errorDetails).toContain("INCOMPLETE_INVITATION_LIFECYCLE");
  });

  it("does not complete when the invitation went to a different address", async () => {
    const { user, invite } = scenario({ userAuth: "auth-3", sentToEmail: "someone-else@example.invalid" });
    const o = op({ inviteId: invite.id, userId: user.id, authUserId: "auth-3", status: "AUTH_CREATED" });
    await reconcileProvisioningOperations();
    expect(o.status).toBe("RECONCILIATION_REQUIRED");
    expect(o.errorDetails).toContain("RECIPIENT_MISMATCH");
  });

  it("does not complete when the invitation's company differs from the membership's", async () => {
    const { user, invite } = scenario({ userAuth: "auth-4", inviteTenant: "tenant-b" });
    const o = op({ inviteId: invite.id, userId: user.id, authUserId: "auth-4", status: "AUTH_CREATED" });
    await reconcileProvisioningOperations();
    expect(o.status).toBe("RECONCILIATION_REQUIRED");
    expect(o.errorDetails).toContain("TENANT_MISMATCH");
  });

  it("does not complete when the membership is not ACTIVE, or the user is not ACTIVE", async () => {
    const a = scenario({ userAuth: "auth-5", membershipStatus: "SUSPENDED" });
    const oa = op({ inviteId: a.invite.id, userId: a.user.id, authUserId: "auth-5", status: "AUTH_CREATED" });
    const b = scenario({ userAuth: "auth-6", userStatus: "SUSPENDED", email: "b@example.invalid" });
    const ob = op({ inviteId: b.invite.id, userId: b.user.id, authUserId: "auth-6", status: "AUTH_CREATED" });
    await reconcileProvisioningOperations();
    expect(oa.status).toBe("RECONCILIATION_REQUIRED");
    expect(oa.errorDetails).toContain("INVALID_MEMBERSHIP_STATE");
    expect(ob.status).toBe("RECONCILIATION_REQUIRED");
    expect(ob.errorDetails).toContain("INACTIVE_USER");
  });

  it("flags an unlinked sign-in id as an ORPHAN_CANDIDATE and never deletes it", async () => {
    const { user, invite } = scenario({ userAuth: null, userStatus: "INVITED", inviteStatus: "REVOKED" });
    const o = op({ inviteId: invite.id, userId: user.id, authUserId: "orphan", status: "AUTH_CREATED" });
    const result = await reconcileProvisioningOperations();
    expect(result.orphansIdentified).toBe(1);
    expect(o.status).toBe("RECONCILIATION_REQUIRED");
    expect(o.authUserId).toBe("orphan");
    expect(o.errorDetails).toContain("ORPHAN_CANDIDATE");
    expect(o.errorDetails).toContain("automatic deletion disabled");
    expect(fake.ops).toContain(o);
  });

  it("skips an invitation under a live lease, but reconciles one whose lease has run out", async () => {
    const live = scenario({ userAuth: null, userStatus: "INVITED", inviteStatus: "PROCESSING", claimedAt: new Date() });
    const liveOp = op({ inviteId: live.invite.id, userId: live.user.id, status: "PENDING" });
    const stale = scenario({
      userAuth: null,
      userStatus: "INVITED",
      inviteStatus: "PROCESSING",
      claimedAt: new Date(Date.now() - 5 * 60 * 1000),
      email: "stale@example.invalid",
    });
    const staleOp = op({ inviteId: stale.invite.id, userId: stale.user.id, status: "PENDING" });

    const result = await reconcileProvisioningOperations();
    expect(result.inFlightLease).toBe(1);
    expect(liveOp.status).toBe("PENDING");
    expect(staleOp.status).toBe("RECONCILIATION_REQUIRED");
  });

  it("leaves operations younger than 15 minutes alone", async () => {
    const { user, invite } = scenario({ userAuth: "auth-7" });
    const o = op({ inviteId: invite.id, userId: user.id, authUserId: "auth-7", status: "AUTH_CREATED", createdAt: new Date() });
    const result = await reconcileProvisioningOperations();
    expect(result.inspected).toBe(0);
    expect(o.status).toBe("AUTH_CREATED");
  });

  it("never overwrites a newer state a worker wrote meanwhile (fencing)", async () => {
    const { user, invite } = scenario({ userAuth: "auth-8" });
    const o = op({ inviteId: invite.id, userId: user.id, authUserId: "auth-8", status: "AUTH_CREATED" });
    // A worker finishes the operation between the reconciler's read and write.
    fake.beforeUpdate = (opId) => {
      if (opId === o.id) o.status = "COMPLETED";
    };
    const result = await reconcileProvisioningOperations();
    expect(result.stateChangeConflicts).toBe(1);
    expect(result.completed).toBe(0);
    expect(o.status).toBe("COMPLETED");
  });
});
