import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateInviteToken,
  hashInviteToken,
  inviteTokenMatches,
  inviteExpiryFrom,
  inviteUrl,
  INVITE_TTL_DAYS,
} from "@/lib/invites/token";
import {
  INVITE_HELD_REASON,
  canResendInvite,
  computeInviteStatus,
  describeClash,
  invitationsHeld,
  describeSignInReadiness,
  isInviteRedeemable,
  MAX_RESENDS,
  normaliseEmail,
  normaliseEmployeeCode,
  RESEND_COOLDOWN_MS,
} from "@/lib/invites/policy";
import {
  ROLE_CONSEQUENCE,
  ROLE_PICKER_ORDER,
  ROLE_TEMPLATES,
  PRIVILEGE_RANK,
  privilegeRank,
} from "@/lib/catalog";

const h = vi.hoisted(() => ({
  calls: [] as string[],
  audit: vi.fn(async (..._a: unknown[]) => {}),
  createAuthUser: vi.fn(async (..._a: unknown[]) => ({ data: { user: { id: "auth-1" } }, error: null }) as { data: { user: { id: string } | null }; error: { message: string } | null }),
  deleteAuthUser: vi.fn(async (..._a: unknown[]) => ({ error: null })),
  updateAuthUser: vi.fn(async (..._a: unknown[]) => ({ error: null })),
  issueLinkInvite: vi.fn(async (..._a: unknown[]) => ({ link: "https://hrms.example/invite/TOKEN123", inviteId: "inv-1" })),
  userCreate: vi.fn(async (..._a: unknown[]) => ({ id: "u1" })),
  userUpdate: vi.fn(async (..._a: unknown[]) => ({})),
  membershipCreate: vi.fn(async (..._a: unknown[]) => ({ id: "mem-1", userId: "u1", user: { displayName: "Ravi Kumar", phone: "+919876543210" } })),
  txFail: false,
  scope: "all" as "all" | Set<string>,
  roleKey: "ADMIN",
  membership: null as unknown,
  invite: null as unknown,
  txError: null as Error | null,
  deliverInvite: vi.fn(async (..._a: unknown[]) => ({ sent: true, link: "https://hrms.example/invite/EMAILTOK" })),
  expired: [] as unknown[],
  phoneHolders: new Set<string>(),
  permissions: new Set<string>(["employees.manage"]),
  customRoles: [] as { key: string; permissions: { permission: { key: string } }[] }[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: vi.fn() }), headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: h.audit, recordSystemAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: vi.fn(async () => h.scope) }));
vi.mock("@/lib/authz/scope", () => ({ visibleIds: vi.fn(() => null) }));
vi.mock("@/lib/authz/guard", () => ({
  checkAccess: vi.fn(async () => ({
    decision: { allowed: true },
    session: {
      source: "db",
      user: { id: "actor", displayName: "Asha Admin", isPlatformAdmin: false },
      tenant: { id: "t1", name: "Brightway", timezone: "Asia/Kolkata" },
      membership: { id: "m-actor", roleKey: h.roleKey },
      permissions: h.permissions,
    },
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  ADMIN_KEY_MISSING: "missing",
  getSupabaseAdmin: () => ({
    auth: { admin: { createUser: h.createAuthUser, deleteUser: h.deleteAuthUser, updateUserById: h.updateAuthUser, getUserById: vi.fn(async () => ({ data: { user: null }, error: null })) } },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(async () => null) }));
vi.mock("@/lib/auth/session", () => ({ ACTIVE_TENANT_COOKIE: "tenant" }));
vi.mock("@/lib/media/urls", () => ({ mediaExists: vi.fn(async () => true) }));
vi.mock("@/lib/employees/leaving", () => ({ applyLeaving: vi.fn(), endSessions: vi.fn(), otherActiveOwners: vi.fn() }));
vi.mock("@/lib/employees/guard", () => ({ statusChangeRefusal: vi.fn() }));
vi.mock("@/lib/invites/deliver", () => ({ deliverInvite: h.deliverInvite, issueLinkInvite: h.issueLinkInvite }));
vi.mock("@/lib/invites/expired", () => ({ BULK_RESEND_LIMIT: 50, expiredInvites: async () => h.expired }));
vi.mock("@/lib/consent/record", () => ({
  appendConsents: vi.fn(),
  consentStandings: vi.fn(async () => []),
  requestMeta: vi.fn(async () => ({ ipAddress: null, userAgent: null })),
  NoticeNotPublished: class extends Error {},
}));
vi.mock("@/lib/db", () => {
  const tx = {
    user: { create: (a: unknown) => { h.calls.push("user.create"); return h.userCreate(a); }, update: (a: unknown) => { h.calls.push("user.update"); return h.userUpdate(a); } },
    tenantMembership: { create: (a: unknown) => { h.calls.push("membership.create"); return h.membershipCreate(a); } },
  };
  return {
    getDb: () => ({
      role: { findMany: async () => h.customRoles },
      designation: { findFirst: async () => ({ id: "d1", name: "Driver", role: { id: "r1", key: "EMPLOYEE", name: "Employee" } }) },
      tenant: { findUnique: async () => ({ selfSignup: false, ownerEmailVerifiedAt: new Date() }) },
      department: { count: async () => 1 }, branch: { count: async () => 1 }, shift: { count: async () => 1 },
      user: {
        findFirst: async (a: { where: { phone?: string } }) =>
          a.where.phone && h.phoneHolders.has(a.where.phone) ? { id: "other", displayName: "Someone", memberships: [] } : null,
      },
      tenantMembership: { findFirst: async () => h.membership, count: async () => 1 },
      employeeInvite: {
        findUnique: async () => h.invite,
        updateMany: async () => ({ count: 1 }),
      },
      identityProvisioningOperation: { create: async () => ({}), updateMany: async () => ({ count: 1 }) },
      $transaction: async (fn: (t: unknown) => Promise<unknown>) => {
        const out = await fn(tx);
        if (h.txError) throw h.txError;
        return out;
      },
    }),
  };
});

import { acceptInviteAction } from "@/lib/invites/accept";
import { inviteEmployeeAction, resendExpiredInvitesAction, resendInviteAction, sendInviteOnWhatsAppAction } from "@/lib/invites/actions";
import { hiddenSignInAddress } from "@/lib/auth/sign-in-identifier";

const NOW = new Date("2026-08-10T10:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("invite tokens", () => {
  it("never repeats a token", () => {
    const seen = new Set(Array.from({ length: 500 }, generateInviteToken));
    expect(seen.size).toBe(500);
  });

  it("produces URL-safe tokens with no padding", () => {
    for (let i = 0; i < 50; i++) {
      expect(generateInviteToken()).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it("matches a token against its own hash", () => {
    const token = generateInviteToken();
    expect(inviteTokenMatches(token, hashInviteToken(token))).toBe(true);
  });

  it("rejects a different token", () => {
    const a = generateInviteToken();
    const b = generateInviteToken();
    expect(inviteTokenMatches(a, hashInviteToken(b))).toBe(false);
  });

  it("rejects a malformed stored hash instead of throwing", () => {
    expect(inviteTokenMatches("anything", "not-hex")).toBe(false);
    expect(inviteTokenMatches("anything", "")).toBe(false);
  });

  it("stores a hash that does not contain the token", () => {
    const token = generateInviteToken();
    expect(hashInviteToken(token)).not.toContain(token.slice(0, 12));
    expect(hashInviteToken(token)).toHaveLength(64);
  });

  it("expires a week out", () => {
    expect(inviteExpiryFrom(NOW).getTime() - NOW.getTime()).toBe(
      INVITE_TTL_DAYS * DAY,
    );
  });

  it("builds a link without doubling the slash", () => {
    expect(inviteUrl("https://flowhrms.example.com/", "abc")).toBe(
      "https://flowhrms.example.com/invite/abc",
    );
  });

  it("escapes a token in the URL", () => {
    expect(inviteUrl("https://x.com", "a/b?c")).toBe(
      "https://x.com/invite/a%2Fb%3Fc",
    );
  });
});

describe("invite status is computed from the clock", () => {
  it("is Not invited when there is no invitation", () => {
    expect(computeInviteStatus(null, NOW).label).toBe("Not invited");
  });

  it("is Pending while live", () => {
    const status = computeInviteStatus(
      { status: "PENDING", expiresAt: later(DAY) },
      NOW,
    );
    expect(status.label).toBe("Pending");
  });

  it("is Expired once the deadline passes, even though the row still says PENDING", () => {
    const status = computeInviteStatus(
      { status: "PENDING", expiresAt: later(-1) },
      NOW,
    );
    expect(status.label).toBe("Expired");
  });

  it("stays Accepted regardless of expiry", () => {
    const status = computeInviteStatus(
      { status: "ACCEPTED", expiresAt: later(-10 * DAY) },
      NOW,
    );
    expect(status.label).toBe("Accepted");
  });

  it("reports Revoked", () => {
    expect(
      computeInviteStatus({ status: "REVOKED", expiresAt: later(DAY) }, NOW)
        .label,
    ).toBe("Revoked");
  });

  it("always carries a word, never colour alone", () => {
    for (const row of [
      { status: "PENDING" as const, expiresAt: later(DAY) },
      { status: "ACCEPTED" as const, expiresAt: later(DAY) },
      { status: "EXPIRED" as const, expiresAt: later(-DAY) },
      { status: "REVOKED" as const, expiresAt: later(DAY) },
    ]) {
      expect(computeInviteStatus(row, NOW).label.length).toBeGreaterThan(0);
    }
  });

  it("says why nothing was sent while the company's invitations are held", () => {
    const status = computeInviteStatus(null, NOW, true);
    expect(status.label).toBe("Not sent — confirm your email");
    expect(status.tone).toBe("warning");
  });

  it("only a never-sent invitation can be held; a real one shows its own state", () => {
    expect(computeInviteStatus({ status: "PENDING", expiresAt: later(DAY) }, NOW, true).label).toBe("Pending");
    expect(computeInviteStatus({ status: "REVOKED", expiresAt: later(DAY) }, NOW, true).label).toBe("Revoked");
  });
});

describe("invitations are held until a self-serve owner confirms their email", () => {
  it("holds them for a company that signed itself up and has not confirmed", () => {
    expect(invitationsHeld({ selfSignup: true, ownerEmailVerifiedAt: null })).toBe(true);
  });

  it("releases them once the owner has confirmed", () => {
    expect(invitationsHeld({ selfSignup: true, ownerEmailVerifiedAt: NOW })).toBe(false);
  });

  it("never holds a company Flowacord set up", () => {
    expect(invitationsHeld({ selfSignup: false, ownerEmailVerifiedAt: null })).toBe(false);
  });

  it("tells the owner the invitation goes out by itself", () => {
    expect(INVITE_HELD_REASON).toMatch(/goes out by itself/);
    expect(INVITE_HELD_REASON).toMatch(/Send it again/);
  });
});

describe("redeeming an invitation", () => {
  it("accepts a live pending invitation", () => {
    expect(
      isInviteRedeemable({ status: "PENDING", expiresAt: later(HOUR) }, NOW).ok,
    ).toBe(true);
  });

  it("refuses an expired one and says what to do", () => {
    const result = isInviteRedeemable(
      { status: "PENDING", expiresAt: later(-HOUR) },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/expired.*new one/i);
  });

  it("refuses a second use and points at sign-in", () => {
    const result = isInviteRedeemable(
      { status: "ACCEPTED", expiresAt: later(HOUR) },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/already been used/i);
  });

  it("refuses a revoked one", () => {
    const result = isInviteRedeemable(
      { status: "REVOKED", expiresAt: later(HOUR) },
      NOW,
    );
    expect(result.ok).toBe(false);
  });

  it("treats the exact expiry moment as expired", () => {
    expect(isInviteRedeemable({ status: "PENDING", expiresAt: NOW }, NOW).ok).toBe(
      false,
    );
  });
});

describe("resending", () => {
  it("allows a first resend", () => {
    expect(
      canResendInvite({ status: "PENDING", resendCount: 0 }, NOW).allowed,
    ).toBe(true);
  });

  it("allows resending an EXPIRED invitation — that is the common case", () => {
    expect(
      canResendInvite({ status: "EXPIRED", resendCount: 1 }, NOW).allowed,
    ).toBe(true);
  });

  it("refuses once accepted", () => {
    const result = canResendInvite(
      { status: "ACCEPTED", resendCount: 0 },
      NOW,
    );
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.reason).toMatch(/already joined/i);
  });

  it("throttles a rapid second send and names the wait", () => {
    const result = canResendInvite(
      { status: "PENDING", resendCount: 1, lastResendAt: later(-30_000) },
      NOW,
    );
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.reason).toMatch(/90 seconds/);
  });

  it("allows again once the cooldown passes", () => {
    expect(
      canResendInvite(
        {
          status: "PENDING",
          resendCount: 1,
          lastResendAt: later(-RESEND_COOLDOWN_MS),
        },
        NOW,
      ).allowed,
    ).toBe(true);
  });

  it("stops at the cap and suggests sharing the link instead", () => {
    const result = canResendInvite(
      { status: "PENDING", resendCount: MAX_RESENDS },
      NOW,
    );
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.reason).toMatch(/directly/i);
  });
});

describe("other identifiers", () => {
  it("lowercases and trims email", () => {
    expect(normaliseEmail("  Ravi.Kumar@Example.COM ")).toBe(
      "ravi.kumar@example.com",
    );
  });

  it("folds employee-code spacing and case", () => {
    expect(normaliseEmployeeCode(" emp 001 ")).toBe("EMP001");
    expect(normaliseEmployeeCode("STF001")).toBe("STF001");
  });
});

describe("duplicate messages respect the tenant boundary", () => {
  it("names the colleague when the clash is inside your own company", () => {
    expect(
      describeClash({
        inThisTenant: true,
        heldElsewhere: false,
        field: "email",
        holderName: "Ravi Kumar",
      }),
    ).toBe("Ravi Kumar already uses this email address.");
  });

  it("never reveals that an address belongs to another company", () => {
    const message = describeClash({
      inThisTenant: false,
      heldElsewhere: true,
      field: "email",
    });
    expect(message).toBeTruthy();
    expect(message).not.toMatch(/another|other compan|already exists|taken by/i);
    expect(message).toMatch(/can't be used here/i);
  });

  it("lets an employee ID repeat across companies", () => {
    expect(
      describeClash({
        inThisTenant: false,
        heldElsewhere: true,
        field: "employeeCode",
      }),
    ).toBeNull();
  });

  it("returns null when nothing clashes", () => {
    expect(
      describeClash({ inThisTenant: false, heldElsewhere: false, field: "mobile" }),
    ).toBeNull();
  });
});

describe("sign-in readiness is stated, not implied", () => {
  it("promises an email when there is one", () => {
    const r = describeSignInReadiness("ravi@example.com");
    expect(r.canInvite).toBe(true);
    expect(r.note).toMatch(/set their password/i);
  });

  it("says plainly that no email means a mobile sign-in and a WhatsApp invitation", () => {
    const r = describeSignInReadiness(null);
    expect(r.canInvite).toBe(true);
    expect(r.note).toMatch(/mobile number/i);
    expect(r.note).toMatch(/WhatsApp/);
  });

  it("treats whitespace as no email", () => {
    expect(describeSignInReadiness("   ").note).toMatch(/WhatsApp/);
  });
});

describe("the role picker defaults to the least it can", () => {
  it("offers Employee first, not Admin", () => {
    // Alphabetical order put Admin first, and a form that defaults to its
    // first option therefore granted Admin to anyone added without opening
    // the dropdown. Reached production; a new hire was created as HR/Admin
    // rather than Employee.
    expect(ROLE_PICKER_ORDER[0]).toBe("EMPLOYEE");
  });

  it("never offers an admin-area role before a non-admin one", () => {
    const opensAdmin = new Set(["MANAGER", "HR", "ADMIN", "SUPER_ADMIN", "OWNER"]);
    const firstAdmin = ROLE_PICKER_ORDER.findIndex((k) => opensAdmin.has(k));
    const lastPlain = ROLE_PICKER_ORDER.reduce(
      (acc, k, i) => (!opensAdmin.has(k) && k !== "VIEWER" ? i : acc),
      -1,
    );
    expect(firstAdmin).toBeGreaterThan(lastPlain);
  });

  it("puts Owner last — the most powerful role is never a default", () => {
    expect(ROLE_PICKER_ORDER[ROLE_PICKER_ORDER.length - 1]).toBe("OWNER");
  });

  it("explains every role it offers", () => {
    for (const key of ROLE_PICKER_ORDER) {
      expect(ROLE_CONSEQUENCE[key], `no consequence line for ${key}`).toBeTruthy();
    }
  });

  it("covers every role template the catalog defines", () => {
    for (const tpl of ROLE_TEMPLATES) {
      expect(ROLE_PICKER_ORDER, `${tpl.key} missing from the picker order`).toContain(tpl.key);
    }
  });

  it("says plainly which roles open the admin area", () => {
    for (const key of ["MANAGER", "HR", "ADMIN", "SUPER_ADMIN"]) {
      expect(ROLE_CONSEQUENCE[key].toLowerCase()).toContain("admin area");
    }
    expect(ROLE_CONSEQUENCE.EMPLOYEE.toLowerCase()).toContain("no admin area");
  });

  it("says team-scoped roles see and act on their own team, not the whole company", () => {
    for (const key of ["TEAM_LEADER", "MANAGER", "VIEWER"]) {
      expect(ROLE_CONSEQUENCE[key].toLowerCase()).toContain("their own team");
    }
  });
});

describe("nobody may grant more authority than they hold", () => {
  it("ranks every role the catalog defines", () => {
    for (const tpl of ROLE_TEMPLATES) {
      expect(PRIVILEGE_RANK[tpl.key], `${tpl.key} has no rank`).toBeDefined();
    }
  });

  it("puts Owner strictly above every other role", () => {
    const owner = privilegeRank("OWNER");
    for (const tpl of ROLE_TEMPLATES) {
      if (tpl.key === "OWNER") continue;
      expect(privilegeRank(tpl.key)).toBeLessThan(owner);
    }
  });

  it("treats Viewer as low authority despite reading a lot", () => {
    // Viewer sees employees and reports but changes nothing, so it must
    // never be treated as senior to Manager or HR.
    expect(privilegeRank("VIEWER")).toBeLessThan(privilegeRank("MANAGER"));
    expect(privilegeRank("VIEWER")).toBeLessThan(privilegeRank("HR"));
  });

  it("stops an Admin creating an Owner", () => {
    expect(privilegeRank("OWNER")).toBeGreaterThan(privilegeRank("ADMIN"));
  });

  it("stops HR promoting someone to Super Admin", () => {
    expect(privilegeRank("SUPER_ADMIN")).toBeGreaterThan(privilegeRank("HR"));
  });

  it("lets a Manager assign roles at or below their own", () => {
    const manager = privilegeRank("MANAGER");
    for (const key of ["EMPLOYEE", "TEAM_LEADER", "VIEWER"]) {
      expect(privilegeRank(key)).toBeLessThanOrEqual(manager);
    }
  });

  it("gives an unknown role the lowest rank rather than trusting it", () => {
    expect(privilegeRank("NOT_A_REAL_ROLE")).toBe(0);
  });
});

// ---------------------------------------------------- people without email

const HIDDEN = "no-email.flowhrms.invalid";
const NO_EMAIL_INPUT = {
  displayName: "Ravi Kumar",
  mobile: "9876543210",
  employmentType: "FULL_TIME" as const,
  designationId: "11111111-1111-4111-8111-111111111111",
};

function resetMocks() {
  h.calls.length = 0;
  h.roleKey = "ADMIN";
  h.scope = "all";
  h.txError = null;
  h.expired = [];
  h.phoneHolders.clear();
  h.permissions = new Set(["employees.manage"]);
  h.customRoles = [];
  for (const m of [h.deliverInvite, h.audit, h.createAuthUser, h.deleteAuthUser, h.updateAuthUser, h.issueLinkInvite, h.userCreate, h.userUpdate, h.membershipCreate]) m.mockClear();
  h.createAuthUser.mockImplementation(async () => ({ data: { user: { id: "auth-1" } }, error: null }));
  h.membership = {
    id: "mem-1",
    status: "INVITED",
    role: { key: "EMPLOYEE" },
    user: { id: "u1", email: null, phone: "+919876543210", displayName: "Ravi Kumar" },
    invites: [],
  };
}

describe("invite without email", () => {
  beforeEach(resetMocks);

  it("invite without email creates a hidden-address sign-in and a LINK invitation", async () => {
    const result = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(result.ok).toBe(true);
    // users row first, then the auth user, then authUserId set.
    expect(h.calls).toEqual(["user.create", "user.update", "membership.create"]);
    expect((h.userCreate.mock.calls[0]![0] as { data: { email: unknown; authUserId: unknown } }).data).toMatchObject({ email: null, authUserId: null });
    const auth = h.createAuthUser.mock.calls[0]![0] as { email: string; email_confirm: boolean; password: string };
    expect(auth.email).toBe(hiddenSignInAddress("u1"));
    expect(auth.email_confirm).toBe(true);
    expect(auth.password.length).toBeGreaterThanOrEqual(24);
    expect(h.userUpdate.mock.calls[0]![0]).toMatchObject({ where: { id: "u1" }, data: { authUserId: "auth-1" } });
    expect(h.issueLinkInvite).toHaveBeenCalledTimes(1);
  });

  it("a number freed by closing an account passes the duplicate check again", async () => {
    // Held: refused. Closing clears users.phone, so nobody holds it any more.
    h.phoneHolders.add("+919876543210");
    const refused = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(refused.ok).toBe(false);
    h.phoneHolders.delete("+919876543210");
    const allowed = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(allowed.ok).toBe(true);
  });

  it("the hidden address is never returned by the action", async () => {
    const result = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(JSON.stringify(result)).not.toContain(HIDDEN);
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(HIDDEN);
    expect(JSON.stringify(h.userUpdate.mock.calls)).not.toContain(HIDDEN);

    h.createAuthUser.mockImplementation(async () => ({ data: { user: null }, error: { message: "boom" } }));
    const failed = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed)).not.toContain(HIDDEN);
  });

  it("rolls the people rows back when the sign-in account cannot be created", async () => {
    h.createAuthUser.mockImplementation(async () => ({ data: { user: null }, error: { message: "boom" } }));
    const result = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(result.ok).toBe(false);
    expect(h.membershipCreate).not.toHaveBeenCalled();
    expect(h.deleteAuthUser).not.toHaveBeenCalled();
  });

  it("deletes the new sign-in account when the database step fails afterwards", async () => {
    h.membershipCreate.mockImplementationOnce(async () => { throw new Error("db down"); });
    await expect(inviteEmployeeAction(NO_EMAIL_INPUT)).rejects.toThrow("db down");
    expect(h.deleteAuthUser).toHaveBeenCalledWith("auth-1");
  });

  it("resend works for a LINK invitation and never emails", async () => {
    const result = await resendInviteAction({ membershipId: "mem-1" });
    expect(result.ok).toBe(true);
    expect(h.issueLinkInvite).toHaveBeenCalledTimes(1);
    expect(result.ok && result.inviteLink).toBe("https://hrms.example/invite/TOKEN123");
  });
});

describe("accept for a person without email", () => {
  beforeEach(resetMocks);
  const PASSWORD = "Correct-Horse-Battery-9";
  const baseInvite = (over: { channel: string; sentToEmail: string | null; email: string | null; authUserId: string | null }) => ({
    id: "inv-1", status: "PENDING", expiresAt: new Date(Date.now() + DAY), tenantId: "t1", membershipId: "mem-1",
    channel: over.channel, sentToEmail: over.sentToEmail, createdAt: new Date(), tenant: { name: "Brightway" },
    membership: {
      status: "INVITED", userId: "u1", role: { key: "EMPLOYEE", name: "Employee" },
      user: { id: "u1", authUserId: over.authUserId, email: over.email, status: "INVITED", displayName: "Ravi Kumar", phone: "+919876543210" },
    },
  });

  it("accept creates a sign-in when missing", async () => {
    h.invite = baseInvite({ channel: "LINK", sentToEmail: null, email: null, authUserId: null });
    h.txError = new Error("STOP"); // we only need to see the sign-in being made
    await acceptInviteAction({ token: "t".repeat(43), password: PASSWORD });
    expect(h.createAuthUser).toHaveBeenCalledTimes(1);
    expect(h.createAuthUser.mock.calls[0]![0]).toMatchObject({
      email: hiddenSignInAddress("u1"),
      email_confirm: true,
      password: PASSWORD,
    });
  });

  it("keeps email invitations exactly as they were", async () => {
    h.invite = baseInvite({ channel: "EMAIL", sentToEmail: "ravi@example.com", email: "ravi@example.com", authUserId: null });
    h.txError = new Error("STOP");
    await acceptInviteAction({ token: "t".repeat(43), password: PASSWORD });
    expect(h.createAuthUser.mock.calls[0]![0]).toMatchObject({ email: "ravi@example.com", password: PASSWORD });
  });

  it("still refuses an email invitation that lost its recipient", async () => {
    h.invite = baseInvite({ channel: "EMAIL", sentToEmail: null, email: null, authUserId: null });
    const r = await acceptInviteAction({ token: "t".repeat(43), password: PASSWORD });
    expect(r.ok).toBe(false);
    expect(h.createAuthUser).not.toHaveBeenCalled();
  });
});

describe("sendInviteOnWhatsAppAction", () => {
  beforeEach(resetMocks);

  it("sendInviteOnWhatsAppAction returns a wa.me link with the full number and audits without it", async () => {
    const result = await sendInviteOnWhatsAppAction("mem-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.url.startsWith("https://wa.me/919876543210?text=")).toBe(true);
    expect(decodeURIComponent(result.url)).toContain("https://hrms.example/invite/TOKEN123");
    expect(h.audit).toHaveBeenCalledTimes(1);
    const event = h.audit.mock.calls[0]![1] as { action: string; metadata: unknown };
    expect(event.action).toBe("employee.invite_whatsapp_sent");
    const logged = JSON.stringify(h.audit.mock.calls);
    expect(logged).not.toContain("9876543210");
    expect(logged).not.toContain("wa.me");
    expect(logged).not.toContain("TOKEN123");
    expect(event.metadata).toEqual({ membershipId: "mem-1", inviteId: "inv-1" });
    expect(JSON.stringify(result)).not.toContain(HIDDEN);
  });

  it("refuses, with no audit and no new link, someone who may not see the number", async () => {
    h.roleKey = "MANAGER";
    h.scope = new Set(["someone-else"]);
    const result = await sendInviteOnWhatsAppAction("mem-1");
    expect(result.ok).toBe(false);
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.issueLinkInvite).not.toHaveBeenCalled();
  });

  it("refuses a person who has an email (their invitation goes by email)", async () => {
    h.membership = { ...(h.membership as object), user: { id: "u1", email: "a@b.com", phone: "+919876543210", displayName: "Ravi" } };
    const result = await sendInviteOnWhatsAppAction("mem-1");
    expect(result.ok).toBe(false);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("refuses someone who already joined", async () => {
    h.membership = { ...(h.membership as object), status: "ACTIVE" };
    const result = await sendInviteOnWhatsAppAction("mem-1");
    expect(result.ok).toBe(false);
    expect(h.issueLinkInvite).not.toHaveBeenCalled();
  });
});

describe("WhatsApp address at add time and on resends (gated and audited)", () => {
  beforeEach(resetMocks);
  const PHONE_DIGITS = "9876543210";

  it("add: hands the admin a wa.me address built from the token just issued, audited without number or link", async () => {
    const result = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.whatsappUrl?.startsWith("https://wa.me/919876543210?text=")).toBe(true);
    expect(decodeURIComponent(result.whatsappUrl!)).toContain(result.inviteLink!);
    expect(h.issueLinkInvite).toHaveBeenCalledTimes(1); // no second token
    const events = h.audit.mock.calls.map((c) => c[1] as { action: string });
    expect(events.filter((e) => e.action === "employee.invite_whatsapp_sent")).toHaveLength(1);
    const logged = JSON.stringify(h.audit.mock.calls);
    expect(logged).not.toContain(PHONE_DIGITS);
    expect(logged).not.toContain("wa.me");
    expect(logged).not.toContain("TOKEN123");
  });

  it("add: someone who may not see numbers gets the link only, and no WhatsApp audit", async () => {
    h.roleKey = "MANAGER";
    h.scope = new Set<string>();
    const result = await inviteEmployeeAction(NO_EMAIL_INPUT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.inviteLink).toBeTruthy();
    expect(result.whatsappUrl).toBeUndefined();
    expect(h.audit.mock.calls.some((c) => (c[1] as { action: string }).action === "employee.invite_whatsapp_sent")).toBe(false);
  });

  it("resend by email: wa.me only when allowed, audited without number or link", async () => {
    h.membership = { id: "mem-1", status: "INVITED", userId: "u1", role: { key: "EMPLOYEE" }, user: { id: "u1", email: "a@b.com", phone: "+919876543210", displayName: "Ravi" }, invites: [] };
    const allowed = await resendInviteAction({ membershipId: "mem-1" });
    expect(allowed.ok && allowed.whatsappUrl).toContain("https://wa.me/919876543210");
    expect(h.audit.mock.calls.filter((c) => (c[1] as { action: string }).action === "employee.invite_whatsapp_sent")).toHaveLength(1);
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(PHONE_DIGITS);

    h.audit.mockClear();
    h.roleKey = "MANAGER";
    h.scope = new Set<string>();
    const refused = await resendInviteAction({ membershipId: "mem-1" });
    expect(refused.ok).toBe(true); // still resent
    expect(h.deliverInvite).toHaveBeenCalledTimes(2);
    expect(refused.ok && refused.whatsappUrl).toBeUndefined();
    expect(h.audit.mock.calls.some((c) => (c[1] as { action: string }).action === "employee.invite_whatsapp_sent")).toBe(false);
  });

  it("bulk resend: one audit row per person whose wa.me address is returned, none for those who fail the gate", async () => {
    h.expired = [
      { membershipId: "m1", userId: "u1", roleKey: "EMPLOYEE", name: "Ravi", email: "a@b.com", phone: "+919876543210", resendCount: 0, lastResendAt: null },
      { membershipId: "m2", userId: "u2", roleKey: "EMPLOYEE", name: "Sita", email: "c@d.com", phone: "+919876543211", resendCount: 0, lastResendAt: null },
    ];
    const r = await resendExpiredInvitesAction();
    expect(r.ok && r.results.every((x) => x.whatsappUrl?.startsWith("https://wa.me/91"))).toBe(true);
    const sent = h.audit.mock.calls.filter((c) => (c[1] as { action: string }).action === "employee.invite_whatsapp_sent");
    expect(sent).toHaveLength(2);
    const logged = JSON.stringify(h.audit.mock.calls);
    expect(logged).not.toContain("98765432");
    expect(logged).not.toContain("EMAILTOK");

    h.audit.mockClear();
    h.roleKey = "EMPLOYEE"; // may invite (mocked) but never see numbers
    const none = await resendExpiredInvitesAction();
    expect(none.ok && none.results.every((x) => x.sent && !x.whatsappUrl && x.link)).toBe(true);
    expect(h.audit.mock.calls.some((c) => (c[1] as { action: string }).action === "employee.invite_whatsapp_sent")).toBe(false);
  });

  it("email invite: deletes the orphaned sign-in account if the records fail", async () => {
    h.membershipCreate.mockImplementationOnce(async () => { throw new Error("db down"); });
    await expect(inviteEmployeeAction({ ...NO_EMAIL_INPUT, email: "ravi@example.com" })).rejects.toThrow("db down");
    expect(h.deleteAuthUser).toHaveBeenCalledWith("auth-1");
  });
});

describe("an invitation link is a way into the account: the password-reset rank rule applies", () => {
  beforeEach(resetMocks);
  const invitedAs = (key: string, email: string | null) => {
    h.membership = {
      id: "mem-1", status: "INVITED", userId: "u1", role: { key },
      user: { id: "u1", email, phone: "+919876543210", displayName: "Ravi" }, invites: [],
    };
  };

  it("HR is refused for an invited Admin: WhatsApp and Send again, nothing issued", async () => {
    h.roleKey = "HR";
    invitedAs("ADMIN", null);
    const wa = await sendInviteOnWhatsAppAction("mem-1");
    expect(wa.ok).toBe(false);
    const again = await resendInviteAction({ membershipId: "mem-1" });
    expect(again.ok).toBe(false);
    expect(!again.ok && again.error).toBe("You can't invite someone with more access than you.");
    invitedAs("ADMIN", "a@b.com");
    expect((await resendInviteAction({ membershipId: "mem-1" })).ok).toBe(false);
    expect(h.issueLinkInvite).not.toHaveBeenCalled();
    expect(h.deliverInvite).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("Admin is allowed for an invited Employee, and the Owner for an invited Admin", async () => {
    invitedAs("EMPLOYEE", null);
    expect((await sendInviteOnWhatsAppAction("mem-1")).ok).toBe(true);
    h.roleKey = "OWNER";
    invitedAs("ADMIN", null);
    expect((await sendInviteOnWhatsAppAction("mem-1")).ok).toBe(true);
    expect((await resendInviteAction({ membershipId: "mem-1" })).ok).toBe(true);
  });

  it("refuses a custom role holding permissions the actor lacks (non-Owner), allows the Owner", async () => {
    h.roleKey = "ADMIN";
    h.customRoles = [{ key: "ACCOUNTS", permissions: [{ permission: { key: "payroll.run" } }] }];
    invitedAs("ACCOUNTS", null);
    const r = await sendInviteOnWhatsAppAction("mem-1");
    expect(!r.ok && r.error).toBe("You can't invite someone who has permissions you don't have.");
    expect((await resendInviteAction({ membershipId: "mem-1" })).ok).toBe(false);
    h.roleKey = "OWNER";
    expect((await sendInviteOnWhatsAppAction("mem-1")).ok).toBe(true);
  });

  it("bulk resend skips people above the actor and issues nothing for them", async () => {
    h.roleKey = "HR";
    h.expired = [
      { membershipId: "m1", userId: "u1", roleKey: "ADMIN", name: "Ravi", email: "a@b.com", phone: "+919876543210", resendCount: 0, lastResendAt: null },
      { membershipId: "m2", userId: "u2", roleKey: "EMPLOYEE", name: "Sita", email: "c@d.com", phone: "+919876543211", resendCount: 0, lastResendAt: null },
    ];
    const r = await resendExpiredInvitesAction();
    expect(r.ok && r.results.map((x) => x.sent)).toEqual([false, true]);
    expect(r.ok && r.results[0]!.link).toBeUndefined();
    expect(h.deliverInvite).toHaveBeenCalledTimes(1);
  });
});
