/**
 * Sign in with email or mobile number (web server action and phone API).
 *
 * Supabase, the database and the rate limiter are mocked. What matters here:
 * a mobile resolves to the address the person's Supabase sign-in really has,
 * and every kind of failure looks and costs the same.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  users: [] as Array<{ id: string; phone: string | null; status: string; authUserId: string | null }>,
  authEmails: {} as Record<string, string | null>,
  logins: {} as Record<string, string>, // address -> password that works
  signIn: vi.fn(),
  getUserById: vi.fn(),
  findFirst: vi.fn(),
  limit: vi.fn(),
  dbUser: null as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { signInWithPassword: state.signIn } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => ({ auth: { admin: { getUserById: state.getUserById } } }),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    user: {
      findFirst: state.findFirst,
      findUnique: async () => state.dbUser,
    },
  }),
}));
vi.mock("@/lib/media/urls", () => ({ mediaUrl: async () => null }));
vi.mock("@/lib/security/rate-limiter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/security/rate-limiter")>()),
  checkRateLimit: state.limit,
}));

import {
  hiddenSignInAddress,
  isHiddenSignInAddress,
  resolveSignInAddress,
  signedInLabel,
  signInTiming,
} from "@/lib/auth/sign-in-identifier";
import { signInAction } from "@/app/(auth)/sign-in/actions";
import { POST as signInRoute } from "@/app/api/v1/auth/sign-in/route";

const GENERIC = "Wrong email/mobile or password.";
const DUMMY = "nobody@no-email.flowhrms.invalid";

const allowed = { allowed: true, limit: 10, remaining: 9, resetAt: 0, retryAfter: 0 };
const blocked = { allowed: false, limit: 10, remaining: 0, resetAt: 0, retryAfter: 60 };

const realTiming = { ...signInTiming };

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  // Failures are padded to a floor (tested below); no padding elsewhere.
  Object.assign(signInTiming, realTiming, { failureFloorMs: 0, failureJitterMs: 0 });
  state.users = [
    { id: "user-hidden", phone: "+919876543210", status: "ACTIVE", authUserId: "auth-hidden" },
    { id: "user-real", phone: "+918765432109", status: "ACTIVE", authUserId: "auth-real" },
    { id: "user-gone", phone: "+917654321098", status: "DELETED", authUserId: "auth-gone" },
  ];
  state.authEmails = {
    "auth-hidden": hiddenSignInAddress("user-hidden"),
    "auth-real": "priya@example.com",
    "auth-gone": "gone@example.com",
  };
  state.logins = {
    [hiddenSignInAddress("user-hidden")]: "right-pass",
    "priya@example.com": "right-pass",
    "meera@example.com": "right-pass",
  };
  state.dbUser = null;
  state.limit.mockReset().mockResolvedValue(allowed);
  state.findFirst.mockReset().mockImplementation(
    async (args: { where: { phone: string; status: { not: string } } }) =>
      state.users.find((u) => u.phone === args.where.phone && u.status !== args.where.status.not) ?? null,
  );
  state.getUserById.mockReset().mockImplementation(async (id: string) => ({
    data: { user: state.authEmails[id] ? { id, email: state.authEmails[id] } : null },
    error: null,
  }));
  state.signIn.mockReset().mockImplementation(async ({ email, password }: { email: string; password: string }) =>
    state.logins[email] === password
      ? { data: { user: { id: "auth-x" }, session: {} }, error: null }
      : { data: { user: null, session: null }, error: { message: "Invalid login credentials" } },
  );
});

describe("hidden sign-in address", () => {
  it("is built from the user id and recognised again", () => {
    expect(hiddenSignInAddress("abc")).toBe("abc@no-email.flowhrms.invalid");
    expect(isHiddenSignInAddress("abc@no-email.flowhrms.invalid")).toBe(true);
    expect(isHiddenSignInAddress("ABC@No-Email.FlowHRMS.invalid")).toBe(true);
    expect(isHiddenSignInAddress("priya@example.com")).toBe(false);
  });
});

describe("signedInLabel (\"Signed in as …\")", () => {
  it("shows the person's real email", () => {
    expect(signedInLabel({ email: "priya@example.com", authEmail: "priya@example.com", phone: "+919876543210" })).toBe(
      "priya@example.com",
    );
  });
  it("never shows the hidden sign-in address: the masked mobile instead", () => {
    const hidden = hiddenSignInAddress("user-hidden");
    expect(signedInLabel({ email: null, authEmail: hidden, phone: "+919876543210" })).toBe("+91 XXXXXXXX10");
    expect(signedInLabel({ email: hidden, authEmail: hidden, phone: "+919876543210" })).toBe("+91 XXXXXXXX10");
  });
  it("falls back to the sign-in email only when it is a real one", () => {
    expect(signedInLabel({ email: null, authEmail: "new@example.com", phone: null })).toBe("new@example.com");
  });
  it("is empty when there is nothing safe to show", () => {
    expect(signedInLabel({ email: null, authEmail: hiddenSignInAddress("x"), phone: null })).toBe("");
    expect(signedInLabel({ email: null, authEmail: undefined, phone: undefined })).toBe("");
  });
});

describe("resolveSignInAddress", () => {
  it("email gives the email, lower-cased; the database is not asked", async () => {
    expect(await resolveSignInAddress("  Priya@Example.com ")).toBe("priya@example.com");
    expect(state.findFirst).not.toHaveBeenCalled();
  });

  it("a mobile gives the address that user's sign-in really has (hidden or real)", async () => {
    expect(await resolveSignInAddress("9876543210")).toBe(hiddenSignInAddress("user-hidden"));
    expect(await resolveSignInAddress("+91 87654-32109")).toBe("priya@example.com");
    expect(state.findFirst.mock.calls[0][0].where).toMatchObject({ phone: "+919876543210", status: { not: "DELETED" } });
  });

  it("is null for unknown, deleted, unlinked, address-less and invalid identifiers", async () => {
    expect(await resolveSignInAddress("9000000000")).toBeNull();
    expect(await resolveSignInAddress("7654321098")).toBeNull();
    state.users.push({ id: "u3", phone: "+916543210987", status: "ACTIVE", authUserId: null });
    expect(await resolveSignInAddress("6543210987")).toBeNull();
    state.users.push({ id: "u4", phone: "+915432109876", status: "ACTIVE", authUserId: "auth-none" });
    expect(await resolveSignInAddress("5432109876")).toBeNull();
    expect(await resolveSignInAddress("not an identifier")).toBeNull();
    expect(await resolveSignInAddress("12345")).toBeNull();
  });

  it("makes the same number of admin lookups for known, unknown, deleted and unlinked numbers", async () => {
    state.users.push({ id: "u3", phone: "+916543210987", status: "ACTIVE", authUserId: null });
    const counts: number[] = [];
    for (const n of ["9876543210", "8765432109", "9000000000", "7654321098", "6543210987"]) {
      state.getUserById.mockClear();
      await resolveSignInAddress(n);
      counts.push(state.getUserById.mock.calls.length);
    }
    expect(counts).toEqual([1, 1, 1, 1, 1]);
    // And an email does no lookup at all, whether or not it exists.
    state.getUserById.mockClear();
    await resolveSignInAddress("ghost@example.com");
    await resolveSignInAddress("priya@example.com");
    expect(state.getUserById).not.toHaveBeenCalled();
  });

  it("does not accept a hidden address typed as an email", async () => {
    expect(await resolveSignInAddress(hiddenSignInAddress("user-hidden"))).toBeNull();
  });
});

describe("signInAction", () => {
  it("signs in by mobile", async () => {
    const r = await signInAction({ identifier: "9876543210", password: "right-pass" });
    expect(r).toEqual({ ok: true, redirectTo: "/" });
    expect(state.signIn).toHaveBeenCalledWith({ email: hiddenSignInAddress("user-hidden"), password: "right-pass" });
  });

  it("signs in by messy mobile", async () => {
    const r = await signInAction({ identifier: " +91 98765-43210 ", password: "right-pass" });
    expect(r.ok).toBe(true);
    expect(state.signIn).toHaveBeenCalledWith({ email: hiddenSignInAddress("user-hidden"), password: "right-pass" });
  });

  it("signs in by mobile for someone who has a real email", async () => {
    const r = await signInAction({ identifier: "08765432109", password: "right-pass" });
    expect(r.ok).toBe(true);
    expect(state.signIn).toHaveBeenCalledWith({ email: "priya@example.com", password: "right-pass" });
  });

  it("signs in by email", async () => {
    const r = await signInAction({ identifier: " Meera@Example.com", password: "right-pass", next: "/leave" });
    expect(r).toEqual({ ok: true, redirectTo: "/leave" });
    expect(state.signIn).toHaveBeenCalledWith({ email: "meera@example.com", password: "right-pass" });
  });

  it("never redirects off the site", async () => {
    for (const next of ["//evil.example", "/\\evil.example", "https://evil.example", undefined]) {
      const r = await signInAction({ identifier: "meera@example.com", password: "right-pass", next });
      expect(r).toEqual({ ok: true, redirectTo: "/" });
    }
  });

  it("unknown mobile and wrong password give the identical result, with the same work", async () => {
    const unknown = await signInAction({ identifier: "9000000000", password: "whatever" });
    const unknownCalls = state.signIn.mock.calls.length;
    const wrong = await signInAction({ identifier: "9876543210", password: "wrong-pass" });
    const wrongCalls = state.signIn.mock.calls.length - unknownCalls;
    const badEmail = await signInAction({ identifier: "ghost@example.com", password: "x" });
    const invalid = await signInAction({ identifier: "hello", password: "x" });

    for (const r of [unknown, wrong, badEmail, invalid]) expect(r).toEqual({ ok: false, error: GENERIC });
    expect(unknownCalls).toBe(1);
    expect(wrongCalls).toBe(1);
    expect(state.signIn.mock.calls[0][0]).toEqual({ email: DUMMY, password: "whatever" });
    expect(state.signIn.mock.calls[3][0]).toEqual({ email: DUMMY, password: "x" });
  });

  it("a deleted user's mobile looks like an unknown one", async () => {
    const r = await signInAction({ identifier: "7654321098", password: "right-pass" });
    expect(r).toEqual({ ok: false, error: GENERIC });
    expect(state.signIn).toHaveBeenCalledWith({ email: DUMMY, password: "right-pass" });
  });

  it("still gives the generic error when looking the address up fails", async () => {
    state.findFirst.mockRejectedValueOnce(new Error("db down"));
    const r = await signInAction({ identifier: "9876543210", password: "right-pass" });
    expect(r).toEqual({ ok: false, error: GENERIC });
    expect(state.signIn).toHaveBeenCalledWith({ email: DUMMY, password: "right-pass" });
  });

  it("rate-limits per identifier and per IP", async () => {
    await signInAction({ identifier: "98765 43210", password: "x" });
    await signInAction({ identifier: "Meera@Example.com", password: "x" });
    await signInAction({ identifier: "  hello ", password: "x" });
    const calls = state.limit.mock.calls.map((c) => c[1]);
    expect(calls).toContainEqual({ action: "sign-in:account", identifier: "+919876543210", maxRequests: 10, windowSeconds: 600 });
    expect(calls).toContainEqual({ action: "sign-in:account", identifier: "meera@example.com", maxRequests: 10, windowSeconds: 600 });
    expect(calls).toContainEqual({ action: "sign-in:account", identifier: "hello", maxRequests: 10, windowSeconds: 600 });
    expect(calls.filter((c) => c.identifier === undefined)).toEqual([
      { action: "sign-in:ip", maxRequests: 30, windowSeconds: 600 },
      { action: "sign-in:ip", maxRequests: 30, windowSeconds: 600 },
      { action: "sign-in:ip", maxRequests: 30, windowSeconds: 600 },
    ]);
    // The per-IP check sees the caller's address.
    const req = state.limit.mock.calls.find((c) => c[1].identifier === undefined)![0] as NextRequest;
    expect(req.headers.get("x-forwarded-for")).toBe("203.0.113.7");
  });

  it("refuses over either limit, before any password check", async () => {
    const tooMany = "Too many attempts. Try again in a few minutes.";
    state.limit.mockImplementation(async (_r: unknown, o: { identifier?: string }) => (o.identifier ? blocked : allowed));
    expect(await signInAction({ identifier: "meera@example.com", password: "right-pass" })).toEqual({ ok: false, error: tooMany });
    state.limit.mockImplementation(async (_r: unknown, o: { identifier?: string }) => (o.identifier ? allowed : blocked));
    expect(await signInAction({ identifier: "meera@example.com", password: "right-pass" })).toEqual({ ok: false, error: tooMany });
    expect(state.signIn).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/auth/sign-in", () => {
  const call = async (body: unknown) => {
    const res = await signInRoute(
      new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: await res.json() };
  };

  beforeEach(() => {
    state.dbUser = {
      id: "user-real",
      email: "priya@example.com",
      displayName: "Priya",
      status: "ACTIVE",
      memberships: [
        {
          status: "ACTIVE",
          employeeCode: "E1",
          photoPath: null,
          role: { key: "EMPLOYEE", name: "Employee" },
          tenant: { id: "t1", name: "Acme", slug: "acme", status: "ACTIVE" },
        },
      ],
    };
    state.signIn.mockImplementation(async ({ email, password }: { email: string; password: string }) =>
      state.logins[email] === password
        ? { data: { user: { id: "auth-real", email, user_metadata: {} }, session: { access_token: "a", refresh_token: "r", expires_at: 1 } }, error: null }
        : { data: { user: null, session: null }, error: { message: "bad" } },
    );
  });

  it("accepts the legacy email field", async () => {
    const r = await call({ email: "Priya@Example.com", password: "right-pass" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, tenant: { id: "t1" }, session: { accessToken: "a" } });
    expect(state.signIn).toHaveBeenCalledWith({ email: "priya@example.com", password: "right-pass" });
  });

  it("accepts identifier, with a mobile number", async () => {
    const r = await call({ identifier: "98765 43210", password: "right-pass" });
    expect(r.status).toBe(200);
    expect(state.signIn).toHaveBeenCalledWith({ email: hiddenSignInAddress("user-hidden"), password: "right-pass" });
  });

  it("answers every failure the same way", async () => {
    const wrong = await call({ identifier: "9876543210", password: "nope" });
    const unknown = await call({ identifier: "9000000000", password: "nope" });
    const bad = await call({ identifier: "hello", password: "nope" });
    for (const r of [wrong, unknown, bad]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ ok: false, error: GENERIC });
    }
    expect(state.signIn).toHaveBeenCalledTimes(3);
    expect(state.signIn).toHaveBeenCalledWith({ email: DUMMY, password: "nope" });
  });

  it("never returns a made-up sign-in address in the profile", async () => {
    state.dbUser = { ...(state.dbUser as object), email: null, displayName: null };
    state.logins[hiddenSignInAddress("user-hidden")] = "right-pass";
    const r = await call({ identifier: "9876543210", password: "right-pass" });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain("no-email.flowhrms.invalid");
    expect(r.body.user.name).toBe("Employee");
  });

  it("limits per identifier and per IP like the website", async () => {
    await call({ identifier: "98765 43210", password: "x" });
    const calls = state.limit.mock.calls.map((c) => c[1]);
    expect(calls).toContainEqual({ action: "sign-in:account", identifier: "+919876543210", maxRequests: 10, windowSeconds: 600 });
    expect(calls).toContainEqual({ action: "sign-in:ip", maxRequests: 30, windowSeconds: 600 });
    state.limit.mockResolvedValue(blocked);
    const r = await call({ identifier: "meera@example.com", password: "right-pass" });
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("still asks for both fields", async () => {
    expect((await call({ password: "x" })).status).toBe(400);
    expect((await call({ identifier: "9876543210" })).status).toBe(400);
    expect(state.signIn).not.toHaveBeenCalled();
  });
});

describe("failure timing", () => {
  // GoTrue runs bcrypt only for addresses that exist, so a registered number
  // fails slower than an unknown one. Every failure is padded to a floor.
  const TOO_MANY = "Too many attempts. Try again in a few minutes.";

  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(signInTiming, { failureFloorMs: 700, failureJitterMs: 100, random: () => 0.5 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function track<T>(p: Promise<T>) {
    const box = { settled: false, value: undefined as T | undefined };
    p.then((v) => {
      box.settled = true;
      box.value = v;
    });
    return box;
  }

  it("the defaults are a 700 ms floor plus up to 100 ms of jitter", () => {
    expect(realTiming.failureFloorMs).toBe(700);
    expect(realTiming.failureJitterMs).toBe(100);
  });

  it("an unknown number waits out the floor (+ jitter) from the start of the attempt", async () => {
    const r = track(signInAction({ identifier: "9000000000", password: "nope" }));
    await vi.advanceTimersByTimeAsync(749);
    expect(r.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.settled).toBe(true);
    expect(r.value).toEqual({ ok: false, error: GENERIC });
  });

  it("a slow wrong password waits only what is left of the floor", async () => {
    state.signIn.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ data: { user: null, session: null }, error: { message: "Invalid login credentials" } }), 600),
        ),
    );
    const r = track(signInAction({ identifier: "9876543210", password: "nope" }));
    await vi.advanceTimersByTimeAsync(749);
    expect(r.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.value).toEqual({ ok: false, error: GENERIC });
  });

  it("a success is not padded", async () => {
    const r = track(signInAction({ identifier: "9876543210", password: "right-pass" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.settled).toBe(true);
    expect(r.value).toMatchObject({ ok: true });
  });

  it("Supabase's own rate limit (429) is 'too many', not 'wrong password'", async () => {
    state.signIn.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Request rate limit reached", status: 429, code: "over_request_rate_limit" },
    });
    const r = track(signInAction({ identifier: "9876543210", password: "right-pass" }));
    await vi.advanceTimersByTimeAsync(800);
    expect(r.value).toEqual({ ok: false, error: TOO_MANY });
  });

  it("Supabase not answering within 5 s is 'too many', not 'wrong password'", async () => {
    state.signIn.mockImplementation(() => new Promise(() => {}));
    const r = track(signInAction({ identifier: "9876543210", password: "right-pass" }));
    await vi.advanceTimersByTimeAsync(4999);
    expect(r.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.value).toEqual({ ok: false, error: TOO_MANY });
  });

  it("the phone API answers Supabase's 429 with its own 429", async () => {
    state.signIn.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Request rate limit reached", status: 429 },
    });
    const res = track(
      signInRoute(
        new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier: "9876543210", password: "x" }),
        }),
      ),
    );
    await vi.advanceTimersByTimeAsync(800);
    expect(res.value?.status).toBe(429);
  });
});
