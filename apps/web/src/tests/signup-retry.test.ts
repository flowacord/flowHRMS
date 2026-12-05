/**
 * The app's sign-up (POST /api/v1/auth/sign-up) when it can't finish, and
 * when it's tried again — without a database or Supabase.
 *
 * What went wrong live: the route checked that two notices were published,
 * made the Supabase sign-in, and then the company's consent record failed
 * because a THIRD notice it points at (Privacy Policy v5) wasn't published.
 * The sign-in stayed; every retry was refused as "already exists"; signing
 * in found no FlowHRMS account.
 *
 * Proven here:
 * - every notice the company's consent needs is checked BEFORE the sign-in
 *   is made, so a missing one creates nothing (503);
 * - a retry finds the sign-in the failed attempt left and carries on with
 *   it — only when the password typed opens it and no FlowHRMS user is
 *   linked to it; one company, one sign-in, nothing deleted;
 * - a wrong password, or a sign-in that already belongs to someone, is
 *   refused as before (409), with nothing created;
 * - an address a FlowHRMS user already has is refused before Supabase is
 *   asked at all;
 * - the owner agrees to the exact notices shown: an app that doesn't say
 *   which it showed, or showed a different version or text, creates nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  /** Notice key -> the published sha256, when it differs from this build's text. */
  publishedSha: {} as Record<string, string>,
  /** Notices published as this build expects. */
  published: new Set<string>(),
  /** Supabase sign-ins: email -> { id, password }. */
  authUsers: new Map<string, { id: string; password: string }>(),
  /** FlowHRMS users. */
  users: [] as Array<{ id: string; email: string; phone: string | null; authUserId: string | null }>,
  provisionFails: false,
  nextId: 1,
  calls: { createUser: 0, deleteUser: 0, provision: 0, signIn: 0 },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/security/rate-limiter", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/auth/api-auth", () => ({ resolveApiAuth: vi.fn(async () => ({ ok: false })) }));
vi.mock("@/lib/signup/owner-verification", () => ({ sendOwnerVerification: vi.fn(async () => {}) }));
vi.mock("@/lib/platform/settings", () => ({ loadTrialSettings: vi.fn(async () => ({ days: 30, modules: [] })) }));

// The real owner.ts decides WHICH notices to check; only the lookup is faked.
vi.mock("@/lib/consent/record", () => ({
  publishedNotice: vi.fn(async (key: string) => {
    if (!state.published.has(key)) throw new Error(`notice ${key} not published`);
    const { appNotice } = await import("@/lib/consent/app-notice");
    const n = appNotice(key as never);
    return { key, version: n.version, sha256: state.publishedSha[key] ?? n.sha256 };
  }),
  appendConsents: vi.fn(async () => []),
  requestMeta: vi.fn(async () => ({ ipAddress: null, userAgent: null })),
}));

/** Creates the FlowHRMS owner (unlinked), as provisionTenant does — or fails. */
vi.mock("@/lib/platform/provision", () => ({
  provisionTenant: vi.fn(async (_db: unknown, input: { ownerEmail: string; slug: string }) => {
    state.calls.provision += 1;
    if (state.provisionFails) throw new Error("consent notice not published");
    const ownerUserId = `user-${state.nextId++}`;
    state.users.push({ id: ownerUserId, email: input.ownerEmail, phone: null, authUserId: null });
    return { ok: true, tenantId: `tenant-${state.nextId++}`, ownerUserId, slug: input.slug, inviteToken: "t" };
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => ({
    auth: {
      admin: {
        createUser: vi.fn(async ({ email, password }: { email: string; password: string }) => {
          state.calls.createUser += 1;
          if (state.authUsers.has(email)) {
            return {
              data: { user: null },
              error: { status: 422, message: "A user with this email address has already been registered" },
            };
          }
          const id = `auth-${state.nextId++}`;
          state.authUsers.set(email, { id, password });
          return { data: { user: { id } }, error: null };
        }),
        deleteUser: vi.fn(async () => {
          state.calls.deleteUser += 1;
          return { data: null, error: null };
        }),
      },
    },
  }),
}));

// Supabase's own password check: the only way a left-over sign-in is reused.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: vi.fn(async ({ email, password }: { email: string; password: string }) => {
        state.calls.signIn += 1;
        const found = state.authUsers.get(email);
        if (!found || found.password !== password) {
          return { data: { user: null, session: null }, error: { status: 400, message: "Invalid login credentials" } };
        }
        return {
          data: {
            user: { id: found.id },
            session: { access_token: "access", refresh_token: "refresh", expires_at: 2_000_000_000 },
          },
          error: null,
        };
      }),
    },
  }),
}));

type Where = {
  authUserId?: string;
  id?: string;
  OR?: Array<{ email?: { equals: string }; phone?: string; authUserId?: string | null }>;
};
const matches = (u: (typeof state.users)[number], w: Where): boolean => {
  if (w.id !== undefined && u.id !== w.id) return false;
  if (w.authUserId !== undefined && u.authUserId !== w.authUserId) return false;
  if (w.OR) {
    return w.OR.some((c) =>
      c.email ? u.email.toLowerCase() === c.email.equals.toLowerCase()
      : c.phone !== undefined ? u.phone === c.phone
      : "authUserId" in c ? u.authUserId === c.authUserId
      : false,
    );
  }
  return true;
};
vi.mock("@/lib/db", () => {
  const db = {
    user: {
      findFirst: vi.fn(async ({ where }: { where: Where }) => {
        const u = state.users.find((x) => matches(x, where));
        return u ? { ...u, memberships: [] } : null;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Where; data: { authUserId: string } }) => {
        const hit = state.users.filter((x) => matches(x, where));
        for (const u of hit) u.authUserId = data.authUserId;
        return { count: hit.length };
      }),
    },
    tenant: { findMany: vi.fn(async () => []) },
    tenantMembership: { updateMany: vi.fn(async () => ({ count: 1 })) },
  };
  return { getDb: () => db };
});

import { POST } from "@/app/api/v1/auth/sign-up/route";
import { SIGN_UP_NOTICE_KEYS, appNotice } from "@/lib/consent/app-notice";
import { shownFrom } from "@flowhrms/validation";

/** What the app sends after showing the sign-up notices (GET /api/v1/auth/sign-up/notices). */
const SHOWN = shownFrom(SIGN_UP_NOTICE_KEYS.map(appNotice));

const EMAIL = "owner@example.com";
const PASSWORD = "Correct-horse-42";
const MOBILE = "9876543210";
const body = (over: Record<string, unknown> = {}) => ({
  companyName: "Flowacord",
  fullName: "Asha Owner",
  email: EMAIL,
  mobileNumber: MOBILE,
  password: PASSWORD,
  dpdpConsent: true,
  shown: SHOWN,
  ...over,
});
const signUp = async (b: Record<string, unknown>) => {
  const res = await POST(
    new NextRequest("http://localhost:3000/api/v1/auth/sign-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(b),
    }),
  );
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "publishable";
  state.published = new Set(["account_holder", "customer_terms", "terms", "privacy"]);
  state.publishedSha = {};
  state.authUsers = new Map();
  state.users = [];
  state.provisionFails = false;
  state.nextId = 1;
  state.calls = { createUser: 0, deleteUser: 0, provision: 0, signIn: 0 };
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("sign-up checks every notice before making the sign-in", () => {
  it.each(["account_holder", "customer_terms", "terms", "privacy"])(
    "with %s unpublished: 503, and no sign-in or company is made",
    async (missing) => {
      state.published.delete(missing);
      const { status } = await signUp(body());
      expect(status).toBe(503);
      expect(state.calls.createUser).toBe(0);
      expect(state.calls.provision).toBe(0);
      expect(state.authUsers.size).toBe(0);
    },
  );
});

describe("a new address", () => {
  it("makes one sign-in and one company, linked together", async () => {
    const { status, json } = await signUp(body());
    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(state.authUsers.size).toBe(1);
    expect(state.users).toHaveLength(1);
    expect(state.users[0].authUserId).toBe(state.authUsers.get(EMAIL)!.id);
    expect(json.session.accessToken).toBe("access");
  });
});

describe("trying again after a sign-up that didn't finish", () => {
  it("carries on with the sign-in it left: one sign-in, one company, nothing deleted", async () => {
    // First attempt: the sign-in is made, the company fails.
    state.provisionFails = true;
    const first = await signUp(body());
    expect(first.status).toBe(500);
    expect(state.authUsers.size).toBe(1);
    expect(state.users).toHaveLength(0);
    const leftId = state.authUsers.get(EMAIL)!.id;

    // The cause is fixed; the person tries again with the same details.
    state.provisionFails = false;
    const second = await signUp(body());
    expect(second.status).toBe(200);
    expect(second.json.ok).toBe(true);
    expect(state.authUsers.size).toBe(1);
    expect(state.users).toHaveLength(1);
    expect(state.users[0].authUserId).toBe(leftId);
    expect(state.calls.deleteUser).toBe(0);
  });

  it("is case-insensitive about the address, as the schema lower-cases it", async () => {
    state.authUsers.set(EMAIL, { id: "auth-left", password: PASSWORD });
    const { status } = await signUp(body({ email: "Owner@Example.COM" }));
    expect(status).toBe(200);
    expect(state.users[0].authUserId).toBe("auth-left");
  });

  it("refuses a different password (409) and makes nothing", async () => {
    state.authUsers.set(EMAIL, { id: "auth-left", password: PASSWORD });
    const { status, json } = await signUp(body({ password: "Another-pass-99" }));
    expect(status).toBe(409);
    expect(json.code).toBe("EMAIL_EXISTS");
    expect(state.calls.provision).toBe(0);
    expect(state.users).toHaveLength(0);
    expect(state.authUsers.get(EMAIL)!.password).toBe(PASSWORD);
  });

  it("refuses a sign-in that already belongs to a FlowHRMS user, even with its password", async () => {
    // Someone whose FlowHRMS account has a different address but this sign-in.
    state.authUsers.set(EMAIL, { id: "auth-taken", password: PASSWORD });
    state.users.push({ id: "user-x", email: "other@example.com", phone: null, authUserId: "auth-taken" });
    const { status, json } = await signUp(body());
    expect(status).toBe(409);
    expect(json.code).toBe("EMAIL_EXISTS");
    expect(state.calls.provision).toBe(0);
    expect(state.users).toHaveLength(1);
  });
});

describe("an address FlowHRMS already has", () => {
  it("is refused before Supabase is asked", async () => {
    state.users.push({ id: "user-y", email: EMAIL, phone: null, authUserId: "auth-y" });
    const { status, json } = await signUp(body());
    expect(status).toBe(409);
    expect(json.code).toBe("EMAIL_EXISTS");
    expect(state.calls.createUser).toBe(0);
    expect(state.calls.signIn).toBe(0);
  });
});

describe("the mobile number", () => {
  it("sign-up refuses a missing mobile: 400, nothing is made", async () => {
    for (const mobileNumber of [undefined, ""]) {
      const { status, json } = await signUp(body({ mobileNumber }));
      expect(status).toBe(400);
      expect(json.fieldErrors.mobileNumber).toBeDefined();
    }
    expect(state.calls.createUser).toBe(0);
    expect(state.calls.provision).toBe(0);
  });

  it("sign-up refuses a taken mobile with \"already registered, please sign in\"", async () => {
    state.users.push({ id: "user-z", email: "other@example.com", phone: `+91${MOBILE}`, authUserId: "auth-z" });
    const { status, json } = await signUp(body());
    expect(status).toBe(409);
    expect(json.error).toMatch(/already registered.*sign in/i);
    expect(state.calls.createUser).toBe(0);
    expect(state.calls.provision).toBe(0);
  });
});

describe("the owner agrees to the notices shown", () => {
  it("an app that doesn't say which notices it showed is asked to update: nothing is made", async () => {
    const { status, json } = await signUp(body({ shown: undefined }));
    expect(status).toBe(400);
    expect(json.code).toBe("APP_UPDATE_REQUIRED");
    expect(state.calls.createUser).toBe(0);
    expect(state.calls.provision).toBe(0);
  });

  it("an older version shown: 409 NOTICE_CHANGED, nothing is made", async () => {
    const stale = { ...SHOWN, customer_terms: { ...SHOWN.customer_terms, version: SHOWN.customer_terms.version - 1 } };
    const { status, json } = await signUp(body({ shown: stale }));
    expect(status).toBe(409);
    expect(json.code).toBe("NOTICE_CHANGED");
    expect(state.calls.createUser).toBe(0);
  });

  it("same version number, different published text: 409 NOTICE_CHANGED, nothing is made", async () => {
    state.publishedSha.account_holder = "f".repeat(64);
    const { status, json } = await signUp(body());
    expect(status).toBe(409);
    expect(json.code).toBe("NOTICE_CHANGED");
    expect(state.calls.createUser).toBe(0);
    expect(state.authUsers.size).toBe(0);
  });
});
