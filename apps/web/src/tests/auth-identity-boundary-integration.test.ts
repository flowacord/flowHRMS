/**
 * Auth identity boundaries & invitation concurrency — against the real
 * database, inside the test company demo-co (and sunrise-traders-sample
 * where a second company is needed). Skips itself without a database.
 *
 * Production safety (PROJECT-HANDBOOK rules 10, 11, 18):
 * - No company is created; invitations, memberships and people are made in
 *   the test companies under unique test+…@example.invalid addresses and
 *   removed afterwards (provisioning operations, invites, memberships,
 *   then users). audit_events and consent_records are never deleted.
 * - Supabase is never called: the admin client and the request's session
 *   are stand-ins (no Supabase account is created, changed or deleted), and
 *   audit writes are captured instead of stored.
 * - The reconciler touches EVERY stale provisioning row in the table, so
 *   its database tests are gated behind FLOWHRMS_TEST_ALLOW_COMPANY_CREATE
 *   and must only ever run against a disposable database. Its rules are
 *   proven without a database in invites-reconcile.test.ts.
 *
 * Covered:
 *  1-3, 5, 28, 29, 34  the users table refuses double links and duplicate
 *                      addresses (case and whitespace) under concurrency;
 *  4, 6, 9, 10, 22, 23 invitation lease claims are single-winner and fenced;
 *  7                   sign-in hands nothing to an identity that isn't a
 *                      linked, active member;
 *  8, 8b               a used sign-in account is never re-passworded via an
 *                      invitation; the unused account the invitation itself
 *                      created gets its password set through the link;
 *  11-14, 16, 35-38    acceptance revalidates everything inside its
 *                      transaction and fails closed, recording
 *                      RECONCILIATION_REQUIRED and writing no consent;
 *  15                  a signed-in but unverified email cannot link;
 *  18, 21, 30, 39      provisioning operations are durable;
 *  27                  suspended users / deactivated memberships are refused
 *                      by the API's auth boundary.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);
/** Only on a disposable database: the reconciler rewrites every stale row. */
const ALLOW_GLOBAL_WRITES = process.env.FLOWHRMS_TEST_ALLOW_COMPANY_CREATE === "1";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [], set: vi.fn() })),
}));
vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(async () => {}),
  recordSystemAuditEvent: vi.fn(async () => {}),
}));

/** Stand-ins for Supabase: the caller's session and the admin API. */
const supa = vi.hoisted(() => ({
  sessionUser: null as null | { id: string; email: string; email_confirmed_at: string | null; confirmed_at?: string | null },
  /** authUserId -> the account as Supabase would report it. */
  accounts: new Map<string, { email: string; last_sign_in_at: string | null }>(),
  /** email -> authUserId, for signInWithPassword with the right password. */
  logins: new Map<string, string>(),
  created: [] as string[],
  passwordSetFor: [] as string[],
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: async () => ({ data: { user: supa.sessionUser }, error: null }),
      signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
        const id = supa.logins.get(email.toLowerCase());
        return id && password === "right-password"
          ? { data: { user: { id, email }, session: { access_token: "t", expires_at: 1 } }, error: null }
          : { data: { user: null, session: null }, error: { message: "Invalid login credentials" } };
      },
    },
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  ADMIN_KEY_MISSING: "Sign-in accounts aren't connected yet.",
  supabaseAdminConfigured: () => true,
  getSupabaseAdmin: () => ({
    auth: {
      admin: {
        createUser: async ({ email }: { email: string }) => {
          const id = crypto.randomUUID();
          supa.accounts.set(id, { email, last_sign_in_at: null });
          supa.created.push(id);
          return { data: { user: { id, email } }, error: null };
        },
        getUserById: async (id: string) => {
          const account = supa.accounts.get(id);
          return account
            ? { data: { user: { id, ...account } }, error: null }
            : { data: { user: null }, error: { message: "User not found" } };
        },
        updateUserById: async (id: string) => {
          supa.passwordSetFor.push(id);
          return { data: { user: { id } }, error: null };
        },
      },
    },
  }),
}));

import { getDb } from "@/lib/db";
import { isInviteRedeemable } from "@/lib/invites/policy";
import { generateInviteToken, hashInviteToken } from "@/lib/invites/token";
import { acceptInviteAction } from "@/lib/invites/accept";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import { consentStandings } from "@/lib/consent/record";
import { resolveApiAuth } from "@/lib/auth/api-auth";
import { POST as signInRoute } from "@/app/api/v1/auth/sign-in/route";
import {
  TEST_COMPANY_A,
  TEST_COMPANY_B,
  TestRecords,
  fixedEmail,
  loadTestCompany,
  throwawayEmail,
  type TestCompany,
  uniqueTestMobile,
} from "./integration-fixtures";

type UserStatus = "ACTIVE" | "INVITED" | "SUSPENDED" | "DEACTIVATED";
type MemberStatus = "ACTIVE" | "INVITED" | "SUSPENDED" | "DEACTIVATED";
type InviteStatus = "PENDING" | "PROCESSING" | "ACCEPTED" | "EXPIRED" | "REVOKED";

const EMPLOYEE_CONSENT = { employee: CURRENT_DOCUMENTS.employee.purposes.map((p) => p.key) };
const DAY = 86_400_000;

const records = new TestRecords();
/** Provisioning operations made directly by tests (some outlive their invite). */
const opIds = new Set<string>();
let companyA: TestCompany;
let companyB: TestCompany;

/** A throwaway person — deleted afterwards. */
async function person(tag: string, data: { authUserId?: string | null; status?: UserStatus; email?: string } = {}) {
  const user = await getDb().user.create({
    data: {
      phone: uniqueTestMobile(),
      email: data.email ?? throwawayEmail(tag),
      displayName: `IT ${tag}`,
      authUserId: data.authUserId ?? null,
      status: data.status ?? "INVITED",
    },
  });
  records.users.add(user.id);
  return user;
}

/** A throwaway person invited to a test company, with their invitation. */
async function invited(
  tag: string,
  opts: {
    authUserId?: string | null;
    userStatus?: UserStatus;
    membershipStatus?: MemberStatus;
    inviteStatus?: InviteStatus;
    sentToEmail?: string | null;
    expiresAt?: Date;
    claimToken?: string | null;
    claimedAt?: Date | null;
    company?: TestCompany;
    inviteCompany?: TestCompany;
  } = {},
) {
  const user = await person(tag, { authUserId: opts.authUserId ?? null, status: opts.userStatus ?? "INVITED" });
  const company = opts.company ?? companyA;
  const membershipId = await records.addMember(getDb(), company, user.id, "EMPLOYEE", {
    status: opts.membershipStatus ?? "INVITED",
  });
  const token = generateInviteToken();
  const invite = await getDb().employeeInvite.create({
    data: {
      tenantId: (opts.inviteCompany ?? company).id,
      membershipId,
      sentToEmail: opts.sentToEmail === undefined ? user.email : opts.sentToEmail,
      tokenHash: hashInviteToken(token),
      expiresAt: opts.expiresAt ?? new Date(Date.now() + DAY),
      status: opts.inviteStatus ?? "PENDING",
      claimToken: opts.claimToken ?? null,
      claimedAt: opts.claimedAt ?? null,
    },
  });
  return { user, email: user.email!, membershipId, token, invite };
}

const accept = (token: string, options?: Parameters<typeof acceptInviteAction>[1]) =>
  acceptInviteAction({ token, password: "ValidPassword123!@#", consents: EMPLOYEE_CONSENT }, options);

const errorOf = (r: { ok: boolean }) => (r as { error?: string }).error ?? "";

async function employeeConsentState(userId: string) {
  const [standing] = await consentStandings(userId, ["employee"]);
  return standing.status.state;
}

describe.skipIf(!HAS_DB)("Security integration: identity boundaries & invitation concurrency", () => {
  beforeAll(async () => {
    companyA = await loadTestCompany(getDb(), TEST_COMPANY_A);
    companyB = await loadTestCompany(getDb(), TEST_COMPANY_B);
  });

  beforeEach(() => {
    supa.sessionUser = null;
    supa.logins.clear();
  });

  afterAll(async () => {
    if (!companyA) return;
    const db = getDb();
    await db.identityProvisioningOperation.deleteMany({
      where: { OR: [{ id: { in: [...opIds] } }, { userId: { in: [...records.users] } }] },
    });
    await records.cleanup(db);
  });

  it("1. Two concurrent attempts to link the same unlinked user: exactly one succeeds", async () => {
    const db = getDb();
    const user = await person("race-unlinked");
    const identityA = randomUUID();
    const identityB = randomUUID();
    const [claimA, claimB] = await Promise.all([
      db.user.updateMany({ where: { id: user.id, authUserId: null }, data: { authUserId: identityA } }),
      db.user.updateMany({ where: { id: user.id, authUserId: null }, data: { authUserId: identityB } }),
    ]);
    expect([claimA.count, claimB.count].sort()).toEqual([0, 1]);
    const updated = await db.user.findUnique({ where: { id: user.id } });
    expect([identityA, identityB]).toContain(updated?.authUserId);
  });

  it("2. A second identity attempting to claim an already-linked user fails closed", async () => {
    const db = getDb();
    const legitimate = randomUUID();
    const user = await person("already-linked", { authUserId: legitimate, status: "ACTIVE" });
    const attacker = await db.user.updateMany({
      where: { id: user.id, authUserId: null },
      data: { authUserId: randomUUID() },
    });
    expect(attacker.count).toBe(0);
    expect((await db.user.findUnique({ where: { id: user.id } }))?.authUserId).toBe(legitimate);
  });

  it("3. A sign-in id resolves to its own user only, never to another user's record", async () => {
    const authA = randomUUID();
    const userA = await person("alice", { authUserId: authA, status: "ACTIVE" });
    const userB = await person("bob", { authUserId: randomUUID(), status: "ACTIVE" });
    const resolved = await getDb().user.findUnique({ where: { authUserId: authA } });
    expect(resolved?.id).toBe(userA.id);
    expect(resolved?.id).not.toBe(userB.id);
  });

  it("4. A revoked or expired invitation cannot be redeemed", async () => {
    const db = getDb();
    const { user, invite, token } = await invited("revoked", {
      inviteStatus: "REVOKED",
      expiresAt: new Date(Date.now() - 3_600_000),
    });
    expect(isInviteRedeemable({ status: invite.status, expiresAt: invite.expiresAt }, new Date()).ok).toBe(false);

    const claim = await db.employeeInvite.updateMany({
      where: { id: invite.id, expiresAt: { gt: new Date() }, status: "PENDING" },
      data: { status: "PROCESSING" },
    });
    expect(claim.count).toBe(0);

    // The real action refuses it too, before writing anything.
    const result = await accept(token);
    expect(result.ok).toBe(false);
    const checked = await db.user.findUnique({ where: { id: user.id } });
    expect(checked?.status).toBe("INVITED");
    expect(checked?.authUserId).toBeNull();
    expect(await db.identityProvisioningOperation.count({ where: { inviteId: invite.id } })).toBe(0);
  });

  it("5. users_email_lower_idx rejects a case-variant duplicate address", async () => {
    const lower = throwawayEmail("priya");
    await person("priya", { email: lower });
    let threw = false;
    try {
      const dup = await getDb().user.create({ data: { phone: uniqueTestMobile(), email: lower.toUpperCase(), displayName: "Priya Upper" } });
      records.users.add(dup.id);
    } catch (err) {
      threw = true;
      const msg = String((err as Error).message || "").toLowerCase();
      expect(msg.includes("unique") || msg.includes("users_email_lower_idx") || msg.includes("users_email_key")).toBe(true);
    }
    expect(threw).toBe(true);
  });

  it("6. An invite stuck in PROCESSING past its lease is reclaimable; a failed attempt activates nothing", async () => {
    const db = getDb();
    const { user, invite, membershipId } = await invited("lease-recover", {
      inviteStatus: "PROCESSING",
      claimToken: randomUUID(),
      claimedAt: new Date(Date.now() - 300_000),
    });
    const now = new Date();
    const reclaimed = await db.employeeInvite.updateMany({
      where: {
        id: invite.id,
        expiresAt: { gt: now },
        OR: [{ status: "PENDING" }, { status: "PROCESSING", claimedAt: { lt: new Date(Date.now() - 120_000) } }],
      },
      data: { status: "PROCESSING", claimToken: randomUUID(), claimedAt: now },
    });
    expect(reclaimed.count).toBe(1);

    await db.employeeInvite.updateMany({
      where: { id: invite.id, status: "PROCESSING" },
      data: { status: "PENDING", claimToken: null, claimedAt: null },
    });
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).toBe("PENDING");
    const finalUser = await db.user.findUnique({ where: { id: user.id } });
    expect(finalUser?.status).toBe("INVITED");
    expect(finalUser?.authUserId).toBeNull();
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("INVITED");
  });

  it("7. Sign-in gives no profile, company or session to an identity that isn't a linked, active member", async () => {
    const db = getDb();
    const call = async (email: string, password = "right-password") => {
      const res = await signInRoute(
        new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        }),
      );
      return { status: res.status, body: await res.json() };
    };
    vi.spyOn(console, "log").mockImplementation(() => {});

    // A real sign-in id that no FlowHRMS user is linked to.
    const strayEmail = throwawayEmail("stray");
    supa.logins.set(strayEmail, randomUUID());
    // A suspended user, and an active one who has only an invitation.
    const suspendedAuth = randomUUID();
    const suspended = await person("signin-suspended", { authUserId: suspendedAuth, status: "SUSPENDED" });
    supa.logins.set(suspended.email!, suspendedAuth);
    const invitedAuth = randomUUID();
    const invitedOnly = await person("signin-invited", { authUserId: invitedAuth, status: "ACTIVE" });
    await records.addMember(db, companyA, invitedOnly.id, "EMPLOYEE", { status: "INVITED" });
    supa.logins.set(invitedOnly.email!, invitedAuth);
    // And an active member, to show the route does let a real member in.
    const memberAuth = randomUUID();
    const member = await person("signin-member", { authUserId: memberAuth, status: "ACTIVE" });
    await records.addMember(db, companyA, member.id, "EMPLOYEE");
    supa.logins.set(member.email!, memberAuth);

    const wrong = await call(member.email!, "wrong-password");
    expect(wrong.status).toBe(401);

    for (const [email, code] of [
      [strayEmail, "ACCOUNT_NOT_PROVISIONED"],
      [suspended.email!, "ACCOUNT_NOT_PROVISIONED"],
      [invitedOnly.email!, undefined],
    ] as const) {
      const r = await call(email);
      expect(r.status).toBe(403);
      expect(r.body.ok).toBe(false);
      if (code) expect(r.body.code).toBe(code);
      expect(r.body.user).toBeUndefined();
      expect(r.body.tenant).toBeUndefined();
      expect(r.body.session).toBeUndefined();
    }

    const ok = await call(member.email!);
    expect(ok.status).toBe(200);
    expect(ok.body.tenant.id).toBe(companyA.id);
    expect(ok.body.user.id).toBe(member.id);
  });

  it("8. An existing, used sign-in account cannot have its password overwritten via an invitation", async () => {
    const db = getDb();
    const existingAuth = randomUUID();
    // An ACTIVE person's account is in use by definition: no lookup needed.
    const { user, invite, token } = await invited("existing-user", { authUserId: existingAuth, userStatus: "ACTIVE" });

    const result = await accept(token);
    expect(result.ok).toBe(false);
    expect(errorOf(result)).toMatch(/already exists|sign in/i);
    expect(supa.passwordSetFor).not.toContain(existingAuth);

    expect((await db.user.findUnique({ where: { id: user.id } }))?.authUserId).toBe(existingAuth);
    const recheck = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(recheck?.status).toBe("PENDING");
    expect(recheck?.claimToken).toBeNull();
  });

  it("8b. The unused account an invitation created gets its password set via the link; once used, the person must sign in", async () => {
    const db = getDb();
    // A fixed test person (their consent, written by the acceptance, can
    // never be deleted — so it is the same person every run, and the
    // consent is written once). Reset to what an invitation leaves behind:
    // INVITED, linked to the sign-in account the invitation made.
    const email = fixedEmail("invitee");
    let invitee = await db.user.findUnique({ where: { email } });
    if (!invitee) {
      invitee = await db.user.create({ data: { phone: uniqueTestMobile(), email, displayName: "IT invitee", authUserId: randomUUID(), status: "INVITED" } });
    } else {
      invitee = await db.user.update({
        where: { id: invitee.id },
        data: { status: "INVITED", authUserId: invitee.authUserId ?? randomUUID() },
      });
    }
    const authId = invitee.authUserId!;
    const membershipId = await records.addMember(db, companyA, invitee.id, "EMPLOYEE", { status: "INVITED" });
    const token = generateInviteToken();
    const invite = await db.employeeInvite.create({
      data: {
        tenantId: companyA.id,
        membershipId,
        sentToEmail: email,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + DAY),
        status: "PENDING",
      },
    });

    // Someone has already signed in to that account: never changed here.
    supa.accounts.set(authId, { email, last_sign_in_at: new Date().toISOString() });
    const refused = await accept(token);
    expect(refused.ok).toBe(false);
    expect(errorOf(refused)).toMatch(/already exists.*sign in/i);
    expect(supa.passwordSetFor).not.toContain(authId);
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).toBe("PENDING");
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("INVITED");

    // Never signed in to: the link sets the password and joins them.
    supa.accounts.set(authId, { email, last_sign_in_at: null });
    const accepted = await accept(token);
    expect(accepted.ok).toBe(true);
    expect(supa.passwordSetFor).toContain(authId);

    const after = await db.user.findUnique({ where: { id: invitee.id } });
    expect(after?.status).toBe("ACTIVE");
    expect(after?.authUserId).toBe(authId);
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("ACTIVE");
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).toBe("ACCEPTED");
    const op = await db.identityProvisioningOperation.findFirst({ where: { inviteId: invite.id }, orderBy: { createdAt: "desc" } });
    expect(op?.status).toBe("COMPLETED");
    expect(op?.authUserId).toBe(authId);
    // Their consent stands (written by the acceptance's own transaction the first time).
    expect(await employeeConsentState(invitee.id)).toBe("current");
  });

  it("9. Two workers on one invitation: only the current claimToken lease owner can finalize", async () => {
    const db = getDb();
    const { invite } = await invited("lease-fencing");
    const tokenA = randomUUID();
    const tokenB = randomUUID();

    const claimA = await db.employeeInvite.updateMany({
      where: { id: invite.id, status: "PENDING" },
      data: { status: "PROCESSING", claimToken: tokenA, claimedAt: new Date(Date.now() - 300_000) },
    });
    expect(claimA.count).toBe(1);

    const claimB = await db.employeeInvite.updateMany({
      where: {
        id: invite.id,
        OR: [{ status: "PENDING" }, { status: "PROCESSING", claimedAt: { lt: new Date(Date.now() - 120_000) } }],
      },
      data: { status: "PROCESSING", claimToken: tokenB, claimedAt: new Date() },
    });
    expect(claimB.count).toBe(1);

    const staleA = await db.employeeInvite.updateMany({
      where: { id: invite.id, status: "PROCESSING", claimToken: tokenA },
      data: { status: "ACCEPTED" },
    });
    expect(staleA.count).toBe(0);

    const validB = await db.employeeInvite.updateMany({
      where: { id: invite.id, status: "PROCESSING", claimToken: tokenB },
      data: { status: "ACCEPTED" },
    });
    expect(validB.count).toBe(1);
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).toBe("ACCEPTED");
  });

  it("10. Worker A cannot roll back or tamper with Worker B's reclaimed lease", async () => {
    const db = getDb();
    const { invite } = await invited("rollback-isolation");
    const tokenA = randomUUID();
    const tokenB = randomUUID();
    await db.employeeInvite.updateMany({
      where: { id: invite.id },
      data: { status: "PROCESSING", claimToken: tokenA, claimedAt: new Date(Date.now() - 300_000) },
    });
    await db.employeeInvite.updateMany({
      where: { id: invite.id },
      data: { status: "PROCESSING", claimToken: tokenB, claimedAt: new Date() },
    });
    const rollbackA = await db.employeeInvite.updateMany({
      where: { id: invite.id, status: "PROCESSING", claimToken: tokenA },
      data: { status: "PENDING", claimToken: null, claimedAt: null },
    });
    expect(rollbackA.count).toBe(0);
    const active = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(active?.status).toBe("PROCESSING");
    expect(active?.claimToken).toBe(tokenB);
  });

  it("11. A user linked elsewhere meanwhile aborts finalization; the foreign identity is not overwritten", async () => {
    const db = getDb();
    const foreign = randomUUID();
    const attempted = randomUUID();
    const claimToken = randomUUID();
    const { user, invite } = await invited("conflict", {
      inviteStatus: "PROCESSING",
      claimToken,
      claimedAt: new Date(),
    });
    await db.user.update({ where: { id: user.id }, data: { authUserId: foreign, status: "ACTIVE" } });

    let txError: unknown = null;
    try {
      await db.$transaction(async (tx) => {
        const current = await tx.user.findUnique({ where: { id: user.id } });
        if (current?.authUserId && current.authUserId !== attempted) {
          throw new Error(`IDENTITY_CONFLICT: User already linked to ${current.authUserId}`);
        }
        await tx.user.update({ where: { id: user.id }, data: { authUserId: attempted } });
        await tx.employeeInvite.updateMany({ where: { id: invite.id, claimToken }, data: { status: "ACCEPTED" } });
      });
    } catch (err) {
      txError = err;
    }
    expect(String((txError as Error)?.message)).toContain("IDENTITY_CONFLICT");
    expect((await db.user.findUnique({ where: { id: user.id } }))?.authUserId).toBe(foreign);
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).not.toBe("ACCEPTED");
  });

  it("12. An invitation whose recipient differs from the employee's current address is rejected", async () => {
    const db = getDb();
    const { user, invite, token, membershipId } = await invited("recipient-binding");
    await db.user.update({ where: { id: user.id }, data: { email: throwawayEmail("recipient-changed") } });

    const result = await accept(token);
    expect(result.ok).toBe(false);
    expect(errorOf(result)).toMatch(/different email address|does not match/i);
    expect((await db.user.findUnique({ where: { id: user.id } }))?.status).toBe("INVITED");
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("INVITED");
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).not.toBe("ACCEPTED");
  });

  it("13. A membership deactivated before finalization aborts acceptance and stays deactivated", async () => {
    const db = getDb();
    const claimToken = randomUUID();
    const { invite, membershipId } = await invited("deact-race", {
      inviteStatus: "PROCESSING",
      claimToken,
      claimedAt: new Date(),
    });
    await db.tenantMembership.update({ where: { id: membershipId }, data: { status: "DEACTIVATED" } });

    let txError: unknown = null;
    try {
      await db.$transaction(async (tx) => {
        const current = await tx.tenantMembership.findUnique({ where: { id: membershipId } });
        if (!current || current.status === "DEACTIVATED") {
          throw new Error("MEMBERSHIP_DEACTIVATED: This membership has been deactivated.");
        }
        await tx.tenantMembership.updateMany({
          where: { id: membershipId, status: { not: "DEACTIVATED" } },
          data: { status: "ACTIVE" },
        });
        await tx.employeeInvite.updateMany({ where: { id: invite.id, claimToken }, data: { status: "ACCEPTED" } });
      });
    } catch (err) {
      txError = err;
    }
    expect(String((txError as Error)?.message)).toContain("MEMBERSHIP_DEACTIVATED");
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("DEACTIVATED");
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).not.toBe("ACCEPTED");
  });

  it("14. An invitation revoked while acceptance is in progress aborts finalization", async () => {
    const db = getDb();
    const claimToken = randomUUID();
    const { invite, membershipId } = await invited("revoke-race", {
      inviteStatus: "PROCESSING",
      claimToken,
      claimedAt: new Date(),
    });
    await db.employeeInvite.update({ where: { id: invite.id }, data: { status: "REVOKED", revokedAt: new Date() } });

    let txError: unknown = null;
    try {
      await db.$transaction(async (tx) => {
        const current = await tx.employeeInvite.findUnique({ where: { id: invite.id } });
        if (!current || current.status !== "PROCESSING" || current.revokedAt !== null) {
          throw new Error("INVITE_REVOKED: This invitation has been revoked.");
        }
        await tx.tenantMembership.update({ where: { id: membershipId }, data: { status: "ACTIVE" } });
        await tx.employeeInvite.updateMany({ where: { id: invite.id, claimToken }, data: { status: "ACCEPTED" } });
      });
    } catch (err) {
      txError = err;
    }
    expect(String((txError as Error)?.message)).toContain("INVITE_REVOKED");
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("INVITED");
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).toBe("REVOKED");
  });

  it("15. A signed-in session whose email isn't verified cannot link an employee record", async () => {
    const db = getDb();
    const { user, invite, token } = await invited("unverified");
    supa.sessionUser = { id: randomUUID(), email: user.email!, email_confirmed_at: null, confirmed_at: null };

    const result = await accept(token);
    expect(result.ok).toBe(false);
    expect(errorOf(result)).toMatch(/not been verified/i);
    const after = await db.user.findUnique({ where: { id: user.id } });
    expect(after?.authUserId).toBeNull();
    expect(after?.status).toBe("INVITED");
    const recheck = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(recheck?.status).toBe("PENDING");
    expect(recheck?.claimToken).toBeNull();
    expect(await db.identityProvisioningOperation.count({ where: { inviteId: invite.id } })).toBe(0);
  });

  it("16. An invitation with no recorded recipient fails closed", async () => {
    const db = getDb();
    const { invite, token, membershipId } = await invited("missing-recipient", { sentToEmail: null });
    const result = await accept(token);
    expect(result.ok).toBe(false);
    expect(errorOf(result)).toMatch(/no recorded recipient/i);
    expect((await db.employeeInvite.findUnique({ where: { id: invite.id } }))?.status).not.toBe("ACCEPTED");
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("INVITED");
  });

  it("18. A failed provisioning transaction is recorded RECONCILIATION_REQUIRED, the user left unlinked", async () => {
    const db = getDb();
    const claimToken = randomUUID();
    const { user, invite } = await invited("prov-track", { inviteStatus: "PROCESSING", claimToken, claimedAt: new Date() });
    const opId = randomUUID();
    opIds.add(opId);
    const orphanedAuth = randomUUID();

    const op = await db.identityProvisioningOperation.create({
      data: { id: opId, inviteId: invite.id, userId: user.id, claimToken, status: "PENDING" },
    });
    expect(op.status).toBe("PENDING");
    await db.identityProvisioningOperation.update({
      where: { id: opId },
      data: { authUserId: orphanedAuth, status: "AUTH_CREATED" },
    });
    await db.identityProvisioningOperation.update({
      where: { id: opId },
      data: { status: "RECONCILIATION_REQUIRED", errorDetails: "Simulated database deadlock during activation" },
    });
    const tracked = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
    expect(tracked?.status).toBe("RECONCILIATION_REQUIRED");
    expect(tracked?.authUserId).toBe(orphanedAuth);
    expect(tracked?.errorDetails).toBe("Simulated database deadlock during activation");
    expect((await db.user.findUnique({ where: { id: user.id } }))?.authUserId).toBeNull();
  });

  it("21. Deleting an operation's invitation and membership keeps the operation (SetNull)", async () => {
    const db = getDb();
    const { user, invite, membershipId } = await invited("audit-retention");
    const opId = randomUUID();
    opIds.add(opId);
    await db.identityProvisioningOperation.create({
      data: { id: opId, inviteId: invite.id, userId: user.id, authUserId: randomUUID(), status: "RECONCILIATION_REQUIRED" },
    });
    await db.employeeInvite.delete({ where: { id: invite.id } });
    await db.tenantMembership.delete({ where: { id: membershipId } });

    const surviving = await db.identityProvisioningOperation.findUnique({ where: { id: opId } });
    expect(surviving).not.toBeNull();
    expect(surviving?.inviteId).toBeNull();
    expect(surviving?.userId).toBe(user.id);
    expect(surviving?.status).toBe("RECONCILIATION_REQUIRED");
  });

  it("22. Two simultaneous claims on one invitation: exactly one winner", async () => {
    const db = getDb();
    const { invite } = await invited("barrier-claim");
    const tokenA = randomUUID();
    const tokenB = randomUUID();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const worker = async (claimToken: string) => {
      await barrier;
      return db.employeeInvite.updateMany({
        where: { id: invite.id, status: "PENDING" },
        data: { status: "PROCESSING", claimToken, claimedAt: new Date() },
      });
    };
    const pA = worker(tokenA);
    const pB = worker(tokenB);
    release();
    const [a, b] = await Promise.all([pA, pB]);
    expect([a.count, b.count].sort()).toEqual([0, 1]);
    const final = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(final?.status).toBe("PROCESSING");
    expect([tokenA, tokenB]).toContain(final?.claimToken);
  });

  it("23. A stale reconciler update cannot overwrite a newer state written by a worker", async () => {
    const db = getDb();
    const authId = randomUUID();
    const { user, invite } = await invited("rec-fence", {
      authUserId: authId,
      userStatus: "ACTIVE",
      membershipStatus: "ACTIVE",
      inviteStatus: "ACCEPTED",
    });
    const opId = randomUUID();
    opIds.add(opId);
    await db.identityProvisioningOperation.create({
      data: { id: opId, inviteId: invite.id, userId: user.id, authUserId: authId, status: "COMPLETED" },
    });
    const stale = await db.identityProvisioningOperation.updateMany({
      where: { id: opId, status: "AUTH_CREATED" },
      data: { status: "RECONCILIATION_REQUIRED" },
    });
    expect(stale.count).toBe(0);
    expect((await db.identityProvisioningOperation.findUnique({ where: { id: opId } }))?.status).toBe("COMPLETED");
  });

  it("27. A suspended user, or a deactivated membership, is refused by the API's auth boundary", async () => {
    const suspended = await person("disabled", { authUserId: randomUUID(), status: "SUSPENDED" });
    await records.addMember(getDb(), companyA, suspended.id, "EMPLOYEE", { status: "DEACTIVATED" });
    const deactivated = await person("deactivated-member", { authUserId: randomUUID(), status: "ACTIVE" });
    await records.addMember(getDb(), companyA, deactivated.id, "EMPLOYEE", { status: "DEACTIVATED" });

    const call = (userId: string) =>
      resolveApiAuth(
        new NextRequest("http://localhost:3000/api/v1/attendance/today", {
          headers: { Authorization: `Bearer test-token:${userId}`, "x-tenant-id": companyA.id },
        }),
      );
    const a = await call(suspended.id);
    expect(a.ok || [a.status, a.code]).toEqual([401, "USER_INACTIVE"]);
    const b = await call(deactivated.id);
    expect(b.ok || [b.status, b.code]).toEqual([403, "FORBIDDEN_TENANT_ACCESS"]);
  });

  it("28. Concurrent creates of one normalized address leave exactly one record", async () => {
    const base = throwawayEmail("concurrent-norm");
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const attempt = async (raw: string) => {
      await barrier;
      return getDb().user.create({ data: { phone: uniqueTestMobile(), email: raw.trim().toLowerCase(), displayName: "Concurrent" } });
    };
    const p1 = attempt(`  ${base}  `);
    const p2 = attempt(base.toUpperCase());
    release();
    const results = await Promise.allSettled([p1, p2]);
    for (const r of results) if (r.status === "fulfilled") records.users.add(r.value.id);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("29. Concurrent identity-linking transactions: one wins, the other fails IDENTITY_CONFLICT without overwriting", async () => {
    const db = getDb();
    const user = await person("tx-link-race");
    const identityA = randomUUID();
    const identityB = randomUUID();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const worker = async (authUserId: string) => {
      await barrier;
      return db.$transaction(async (tx) => {
        const current = await tx.user.findUnique({ where: { id: user.id } });
        if (current?.authUserId && current.authUserId !== authUserId) {
          throw new Error(`IDENTITY_CONFLICT: User already linked to ${current.authUserId}`);
        }
        const link = await tx.user.updateMany({
          where: { id: user.id, OR: [{ authUserId: null }, { authUserId }] },
          data: { authUserId, status: "ACTIVE" },
        });
        if (link.count !== 1) throw new Error("IDENTITY_CONFLICT: User was linked by another operation.");
        return authUserId;
      });
    };
    const pA = worker(identityA);
    const pB = worker(identityB);
    release();
    const results = await Promise.allSettled([pA, pB]);
    const won = results.filter((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(String(lost[0].reason?.message)).toContain("IDENTITY_CONFLICT");
    expect((await db.user.findUnique({ where: { id: user.id } }))?.authUserId).toBe(won[0].value);
  });

  it("30. An aborted transaction's operation is retained in RECONCILIATION_REQUIRED, never COMPLETED", async () => {
    const db = getDb();
    const { user, invite } = await invited("tx-fail-retain");
    const opId = randomUUID();
    opIds.add(opId);
    const authId = randomUUID();
    await db.identityProvisioningOperation.create({
      data: { id: opId, inviteId: invite.id, userId: user.id, authUserId: authId, status: "AUTH_CREATED" },
    });
    await db.identityProvisioningOperation.updateMany({
      where: { id: opId, status: { in: ["PENDING", "AUTH_CREATED"] } },
      data: { status: "RECONCILIATION_REQUIRED", authUserId: authId, errorDetails: "Simulated transaction abort" },
    });
    expect((await db.identityProvisioningOperation.findUnique({ where: { id: opId } }))?.status).toBe(
      "RECONCILIATION_REQUIRED",
    );
  });

  it("34. users_email_lower_idx rejects a duplicate that differs only by case and surrounding whitespace", async () => {
    const base = throwawayEmail("raw-unique");
    await person("raw-unique", { email: `  ${base}  ` });
    let threw = false;
    try {
      const dup = await getDb().user.create({ data: { phone: uniqueTestMobile(), email: base.toUpperCase(), displayName: "Raw 2" } });
      records.users.add(dup.id);
    } catch (err) {
      threw = true;
      const msg = String((err as Error).message || "").toLowerCase();
      expect(msg.includes("unique") || msg.includes("users_email_lower_idx") || msg.includes("users_email_key")).toBe(true);
    }
    expect(threw).toBe(true);
  });

  it("35. A recipient blanked mid-acceptance fails closed inside the transaction, writing no consent", async () => {
    const db = getDb();
    const { user, invite, token, membershipId } = await invited("ws-recipient");
    const result = await accept(token, {
      beforeTransaction: async () => {
        await db.employeeInvite.update({ where: { id: invite.id }, data: { sentToEmail: "   " } });
      },
    });
    expect(result.ok).toBe(false);
    expect(errorOf(result)).toMatch(/modified while this invitation was pending/i);

    const op = await db.identityProvisioningOperation.findFirst({ where: { inviteId: invite.id } });
    expect(op?.status).toBe("RECONCILIATION_REQUIRED");
    expect(op?.errorDetails).toContain("RECIPIENT_MISSING");
    const recheck = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(recheck?.status).toBe("PENDING");
    expect(recheck?.claimToken).toBeNull();
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("INVITED");
    expect((await db.user.findUnique({ where: { id: user.id } }))?.authUserId).toBeNull();
    // Consent is written inside the acceptance transaction: none was kept.
    expect(await employeeConsentState(user.id)).toBe("missing");
  });

  it("36. A user address blanked mid-acceptance fails closed inside the transaction", async () => {
    const db = getDb();
    const { user, invite, token } = await invited("ws-user");
    const result = await accept(token, {
      beforeTransaction: async () => {
        await db.user.update({ where: { id: user.id }, data: { email: "   " } });
      },
    });
    expect(result.ok).toBe(false);
    expect(errorOf(result)).toMatch(/modified while this invitation was pending/i);

    const op = await db.identityProvisioningOperation.findFirst({ where: { inviteId: invite.id } });
    expect(op?.status).toBe("RECONCILIATION_REQUIRED");
    expect(op?.errorDetails).toContain("USER_EMAIL_MISSING");
    const after = await db.user.findUnique({ where: { id: user.id } });
    expect(after?.status).toBe("INVITED");
    expect(after?.authUserId).toBeNull();
    const recheck = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(recheck?.status).toBe("PENDING");
    expect(recheck?.claimToken).toBeNull();
    expect(await employeeConsentState(user.id)).toBe("missing");
  });

  it("37. A user or membership suspended mid-acceptance is refused and not reactivated", async () => {
    const db = getDb();
    const a = await invited("susp-user");
    const resultA = await accept(a.token, {
      beforeTransaction: async () => {
        await db.user.update({ where: { id: a.user.id }, data: { status: "SUSPENDED" } });
      },
    });
    expect(resultA.ok).toBe(false);
    expect(errorOf(resultA)).toMatch(/closed|speak to your admin/i);
    const userA = await db.user.findUnique({ where: { id: a.user.id } });
    expect(userA?.status).toBe("SUSPENDED");
    expect(userA?.authUserId).toBeNull();
    expect((await db.tenantMembership.findUnique({ where: { id: a.membershipId } }))?.status).toBe("INVITED");
    const opA = await db.identityProvisioningOperation.findFirst({ where: { inviteId: a.invite.id } });
    expect(opA?.status).toBe("RECONCILIATION_REQUIRED");
    expect(opA?.errorDetails).toContain("USER_SUSPENDED");

    const b = await invited("susp-member");
    const resultB = await accept(b.token, {
      beforeTransaction: async () => {
        await db.tenantMembership.update({ where: { id: b.membershipId }, data: { status: "SUSPENDED" } });
      },
    });
    expect(resultB.ok).toBe(false);
    expect(errorOf(resultB)).toMatch(/closed|speak to your admin/i);
    expect((await db.tenantMembership.findUnique({ where: { id: b.membershipId } }))?.status).toBe("SUSPENDED");
    const opB = await db.identityProvisioningOperation.findFirst({ where: { inviteId: b.invite.id } });
    expect(opB?.status).toBe("RECONCILIATION_REQUIRED");
    expect(opB?.errorDetails).toContain("MEMBERSHIP_SUSPENDED");
  });

  it("38. An invitation expiring between claim and final transaction aborts acceptance and reverts the claim", async () => {
    const db = getDb();
    const { user, invite, token, membershipId } = await invited("exp-race");
    const result = await accept(token, {
      beforeTransaction: async () => {
        await db.employeeInvite.update({ where: { id: invite.id }, data: { expiresAt: new Date(Date.now() - 5000) } });
      },
    });
    expect(result.ok).toBe(false);
    expect(errorOf(result)).toMatch(/doesn't work|expired/i);
    const op = await db.identityProvisioningOperation.findFirst({ where: { inviteId: invite.id } });
    expect(op?.status).toBe("RECONCILIATION_REQUIRED");
    expect(op?.errorDetails).toContain("INVITE_EXPIRED");
    const recheck = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(recheck?.status).toBe("PENDING");
    expect(recheck?.claimToken).toBeNull();
    expect((await db.tenantMembership.findUnique({ where: { id: membershipId } }))?.status).toBe("INVITED");
    expect((await db.user.findUnique({ where: { id: user.id } }))?.authUserId).toBeNull();
    expect(await employeeConsentState(user.id)).toBe("missing");
  });

  it("39. Sign-in account created, then the database fails: RECONCILIATION_REQUIRED with the account id kept", async () => {
    const db = getDb();
    const { user, invite, token } = await invited("prov-fail");
    const txSpy = vi.spyOn(db, "$transaction").mockImplementationOnce(async () => {
      throw new Error("DEADLOCK_DETECTED: Database deadlock encountered during activation transaction");
    });
    try {
      const result = await accept(token);
      expect(result.ok).toBe(false);
      expect(errorOf(result)).toMatch(/database error|try again/i);
    } finally {
      txSpy.mockRestore();
    }
    const op = await db.identityProvisioningOperation.findFirst({ where: { inviteId: invite.id } });
    expect(op?.status).toBe("RECONCILIATION_REQUIRED");
    expect(op?.authUserId).toBeTruthy();
    expect(supa.created).toContain(op?.authUserId);
    expect(op?.errorDetails).toContain("DEADLOCK_DETECTED");
    const after = await db.user.findUnique({ where: { id: user.id } });
    expect(after?.authUserId).toBeNull();
    expect(after?.status).toBe("INVITED");
    const recheck = await db.employeeInvite.findUnique({ where: { id: invite.id } });
    expect(recheck?.status).toBe("PENDING");
    expect(recheck?.claimToken).toBeNull();
  });

  /**
   * GATED: reconcileProvisioningOperations() has no scope — it inspects and
   * rewrites EVERY stale provisioning operation in the table, including real
   * customers'. NEVER run against production. Set
   * FLOWHRMS_TEST_ALLOW_COMPANY_CREATE=1 only on a disposable database.
   * Assertions are made only on the rows these tests create.
   */
  describe.skipIf(!ALLOW_GLOBAL_WRITES)("reconciler (disposable database only)", () => {
    const STALE = () => new Date(Date.now() - 20 * 60 * 1000);
    const reconcile = async () => (await import("@/lib/invites/reconcile")).reconcileProvisioningOperations();
    const staleOp = async (data: {
      inviteId: string;
      userId: string;
      authUserId: string | null;
      status: "PENDING" | "AUTH_CREATED" | "RECONCILIATION_REQUIRED";
    }) => {
      const id = randomUUID();
      opIds.add(id);
      await getDb().identityProvisioningOperation.create({ data: { id, ...data, createdAt: STALE() } });
      return id;
    };
    const opById = (id: string) => getDb().identityProvisioningOperation.findUnique({ where: { id } });

    it("19. an adopted operation whose invariants all hold is marked COMPLETED, the user untouched", async () => {
      const authId = randomUUID();
      const s = await invited("rec-adopt", { authUserId: authId, userStatus: "ACTIVE", membershipStatus: "ACTIVE", inviteStatus: "ACCEPTED" });
      const id = await staleOp({ inviteId: s.invite.id, userId: s.user.id, authUserId: authId, status: "RECONCILIATION_REQUIRED" });
      await reconcile();
      expect((await opById(id))?.status).toBe("COMPLETED");
      expect((await getDb().user.findUnique({ where: { id: s.user.id } }))?.authUserId).toBe(authId);
    });

    it("20. a sign-in id linked to an unexpected user is flagged AMBIGUOUS_CONFLICT", async () => {
      const shared = randomUUID();
      const s = await invited("rec-intended");
      const unexpected = await person("rec-unexpected", { authUserId: shared, status: "ACTIVE" });
      const id = await staleOp({ inviteId: s.invite.id, userId: s.user.id, authUserId: shared, status: "RECONCILIATION_REQUIRED" });
      await reconcile();
      const op = await opById(id);
      expect(op?.status).toBe("AMBIGUOUS_CONFLICT");
      expect(op?.errorDetails).toContain("unexpected user");
      expect((await getDb().user.findUnique({ where: { id: unexpected.id } }))?.authUserId).toBe(shared);
    });

    it("24/31. no recorded sign-in id is never CLEANED_UP, even under an expired lease", async () => {
      const revoked = await invited("rec-no-auth", { inviteStatus: "REVOKED" });
      const idA = await staleOp({ inviteId: revoked.invite.id, userId: revoked.user.id, authUserId: null, status: "PENDING" });
      const staleLease = await invited("rec-stale-lease", {
        inviteStatus: "PROCESSING",
        claimToken: randomUUID(),
        claimedAt: new Date(Date.now() - 5 * 60 * 1000),
      });
      const idB = await staleOp({ inviteId: staleLease.invite.id, userId: staleLease.user.id, authUserId: null, status: "PENDING" });
      await reconcile();
      for (const id of [idA, idB]) {
        const op = await opById(id);
        expect(op?.status).toBe("RECONCILIATION_REQUIRED");
        expect(op?.errorDetails).toContain("UNCONFIRMED_AUTH_STATE");
      }
    });

    it("25/32/33. a linked user is not COMPLETED unless invitation, recipient and company all match", async () => {
      const a = randomUUID();
      const pending = await invited("rec-non-accepted", { authUserId: a, userStatus: "ACTIVE", membershipStatus: "ACTIVE", inviteStatus: "PENDING" });
      const idA = await staleOp({ inviteId: pending.invite.id, userId: pending.user.id, authUserId: a, status: "AUTH_CREATED" });

      const b = randomUUID();
      const mismatch = await invited("rec-recipient", {
        authUserId: b,
        userStatus: "ACTIVE",
        membershipStatus: "ACTIVE",
        inviteStatus: "ACCEPTED",
        sentToEmail: throwawayEmail("rec-recipient-other"),
      });
      const idB = await staleOp({ inviteId: mismatch.invite.id, userId: mismatch.user.id, authUserId: b, status: "AUTH_CREATED" });

      const c = randomUUID();
      const crossCompany = await invited("rec-tenant", {
        authUserId: c,
        userStatus: "ACTIVE",
        membershipStatus: "ACTIVE",
        inviteStatus: "ACCEPTED",
        company: companyB,
        inviteCompany: companyA,
      });
      const idC = await staleOp({ inviteId: crossCompany.invite.id, userId: crossCompany.user.id, authUserId: c, status: "AUTH_CREATED" });

      await reconcile();
      const [opA, opB, opC] = await Promise.all([opById(idA), opById(idB), opById(idC)]);
      expect(opA?.status).toBe("RECONCILIATION_REQUIRED");
      expect(opA?.errorDetails).toContain("INCOMPLETE_INVITATION_LIFECYCLE");
      expect(opB?.status).toBe("RECONCILIATION_REQUIRED");
      expect(opB?.errorDetails).toContain("RECIPIENT_MISMATCH");
      expect(opC?.status).toBe("RECONCILIATION_REQUIRED");
      expect(opC?.errorDetails).toContain("TENANT_MISMATCH");
    });

    it("26/39. an unlinked sign-in id is an ORPHAN_CANDIDATE and is never deleted", async () => {
      const db = getDb();
      const s = await invited("rec-orphan", { inviteStatus: "REVOKED" });
      const orphan = randomUUID();
      const id = await staleOp({ inviteId: s.invite.id, userId: s.user.id, authUserId: orphan, status: "AUTH_CREATED" });

      // And the one left behind by a real acceptance whose transaction failed.
      const f = await invited("rec-prov-fail");
      const txSpy = vi.spyOn(db, "$transaction").mockImplementationOnce(async () => {
        throw new Error("DEADLOCK_DETECTED: simulated");
      });
      try {
        expect((await accept(f.token)).ok).toBe(false);
      } finally {
        txSpy.mockRestore();
      }
      const failed = await db.identityProvisioningOperation.findFirstOrThrow({ where: { inviteId: f.invite.id } });
      opIds.add(failed.id);
      await db.identityProvisioningOperation.update({ where: { id: failed.id }, data: { createdAt: STALE() } });

      await reconcile();
      for (const [opId, authId] of [
        [id, orphan],
        [failed.id, failed.authUserId],
      ] as const) {
        const op = await opById(opId);
        expect(op?.status).toBe("RECONCILIATION_REQUIRED");
        expect(op?.authUserId).toBe(authId);
        expect(op?.errorDetails).toContain("ORPHAN_CANDIDATE");
        expect(op?.errorDetails).toContain("automatic deletion disabled");
      }
    });
  });
});
