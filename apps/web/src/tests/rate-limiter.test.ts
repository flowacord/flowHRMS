/**
 * Rate limiter (lib/security/rate-limiter.ts) — pure logic, no database.
 *
 * The Postgres store is replaced by an in-memory stand-in that runs the
 * same counting rule as the SQL (count per key until reset_at passes), so
 * these prove what the code decides from what the store returns:
 *
 * 1. Requests within the limit are allowed and the remaining count falls.
 * 2. Over the limit: refused, and rateLimitResponse is a 429 with the
 *    standard headers.
 * 3. Different addresses, actions and accounts have separate counters.
 * 4. Keys are `action:<sha256>` — no address or email is ever stored, and
 *    an account's email is matched case-insensitively.
 * 5. getClientIp takes the FIRST X-Forwarded-For entry, then X-Real-IP,
 *    then "unknown".
 * 6. A store error FAILS CLOSED (refused, retry in 30 s).
 * 7. No table is created at runtime (the table comes from a migration).
 * 8. /api/v1/auth/sign-in answers the 31st attempt from one address (30 per
 *    10 minutes) with 429, before any password check.
 *
 * The real table is exercised by rate-limiter-integration.test.ts.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const store = vi.hoisted(() => ({
  rows: new Map<string, { count: number; resetAt: Date }>(),
  sql: [] as string[],
  keys: [] as string[],
  fail: false,
}));

vi.mock("@/lib/db", () => ({
  hasDatabaseConfig: () => true,
  getDb: () => ({
    $queryRawUnsafe: vi.fn(async (sql: string, key: string, resetAt: Date) => {
      store.sql.push(sql);
      store.keys.push(key);
      if (store.fail) throw new Error("connection refused");
      const row = store.rows.get(key);
      const next =
        !row || row.resetAt.getTime() <= Date.now()
          ? { count: 1, resetAt }
          : { count: row.count + 1, resetAt: row.resetAt };
      store.rows.set(key, next);
      return [{ count: next.count, reset_at: next.resetAt }];
    }),
    $executeRawUnsafe: vi.fn(async (sql: string) => {
      store.sql.push(sql);
      return 0;
    }),
  }),
}));

// Sign-in's password check must never be reached on a refused request;
// with no Supabase client it answers 401 for the allowed ones.
const signInCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => {
    signInCalls.count += 1;
    return null;
  }),
}));
vi.mock("@/lib/media/urls", () => ({ mediaUrl: vi.fn(async () => null) }));

import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/security/rate-limiter";
import { POST as signInRoute } from "@/app/api/v1/auth/sign-in/route";
import { signInTiming } from "@/lib/auth/sign-in-identifier";

// Failed sign-ins are padded to a floor (tested in sign-in-identifier.test.ts);
// these tests count attempts, not time.
signInTiming.failureFloorMs = 0;
signInTiming.failureJitterMs = 0;

const sha = (s: string) => createHash("sha256").update(s.toLowerCase()).digest("hex");

function req(headers: Record<string, string> = {}, opts: { limited?: boolean } = { limited: true }) {
  return new NextRequest("http://localhost:3000/api/v1/test", {
    headers: { ...(opts.limited ? { "x-test-rate-limit": "1" } : {}), ...headers },
  });
}

describe("rate limiter (no database)", () => {
  const savedUpstash = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };

  beforeEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    store.rows.clear();
    store.sql.length = 0;
    store.keys.length = 0;
    store.fail = false;
    signInCalls.count = 0;
  });

  afterEach(() => {
    if (savedUpstash.url !== undefined) process.env.UPSTASH_REDIS_REST_URL = savedUpstash.url;
    if (savedUpstash.token !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = savedUpstash.token;
    vi.restoreAllMocks();
  });

  it("allows requests within the limit and counts down what is left", async () => {
    const r = req({ "x-forwarded-for": "192.0.2.10" });
    const opts = { action: "test-action", maxRequests: 3, windowSeconds: 60 };
    const remaining = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await checkRateLimit(r, opts);
      expect(res.allowed).toBe(true);
      expect(res.retryAfter).toBe(0);
      remaining.push(res.remaining);
    }
    expect(remaining).toEqual([2, 1, 0]);
  });

  it("refuses over the limit and answers 429 with the standard headers", async () => {
    const r = req({ "x-forwarded-for": "192.0.2.11" });
    const opts = { action: "test-action", maxRequests: 3, windowSeconds: 60 };
    for (let i = 0; i < 3; i += 1) await checkRateLimit(r, opts);
    const blocked = await checkRateLimit(r, opts);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfter).toBeGreaterThan(0);
    expect(blocked.retryAfter).toBeLessThanOrEqual(60);

    const res = rateLimitResponse(blocked);
    const body = await res.json();
    expect(res.status).toBe(429);
    expect(body).toMatchObject({ ok: false, code: "RATE_LIMIT_EXCEEDED", retryAfter: blocked.retryAfter });
    expect(res.headers.get("Retry-After")).toBe(String(blocked.retryAfter));
    expect(res.headers.get("X-RateLimit-Limit")).toBe("3");
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(res.headers.get("X-RateLimit-Reset")).toBe(String(blocked.resetAt));
  });

  it("keeps separate counters per address, per action and per account", async () => {
    const opts = { action: "isolated", maxRequests: 2, windowSeconds: 60 };
    const a = req({ "x-forwarded-for": "10.0.0.1" });
    const b = req({ "x-forwarded-for": "10.0.0.2" });
    await checkRateLimit(a, opts);
    await checkRateLimit(a, opts);
    expect((await checkRateLimit(a, opts)).allowed).toBe(false);

    const fromB = await checkRateLimit(b, opts);
    expect(fromB.allowed).toBe(true);
    expect(fromB.remaining).toBe(1);

    const otherAction = await checkRateLimit(a, { ...opts, action: "isolated-2" });
    expect(otherAction.allowed).toBe(true);

    // Per account: the identifier wins over the address, whatever address is used.
    const acct = { action: "acct", maxRequests: 1, windowSeconds: 60, identifier: "Victim@Example.com" };
    expect((await checkRateLimit(a, acct)).allowed).toBe(true);
    expect((await checkRateLimit(b, { ...acct, identifier: "victim@example.COM" })).allowed).toBe(false);
  });

  it("stores only hashed keys: never the address or the email", async () => {
    await checkRateLimit(req({ "x-forwarded-for": "198.51.100.7" }), {
      action: "auth:sign-in",
      maxRequests: 5,
      windowSeconds: 60,
    });
    await checkRateLimit(req({ "x-forwarded-for": "198.51.100.7" }), {
      action: "auth:sign-in:account",
      identifier: "Someone@Example.com",
      maxRequests: 10,
      windowSeconds: 900,
    });
    expect(store.keys).toEqual([
      `auth:sign-in:${sha("198.51.100.7")}`,
      `auth:sign-in:account:${sha("someone@example.com")}`,
    ]);
    for (const key of store.keys) {
      expect(key).not.toContain("198.51.100.7");
      expect(key.toLowerCase()).not.toContain("someone@example.com");
      expect(key).toMatch(/^[a-z:-]+:[0-9a-f]{64}$/);
    }
  });

  it("reads the first X-Forwarded-For entry, then X-Real-IP, else 'unknown'", () => {
    expect(getClientIp(req({ "x-forwarded-for": "203.0.113.5, 10.0.0.1, 10.0.0.2" }))).toBe("203.0.113.5");
    expect(getClientIp(req({ "x-forwarded-for": " 203.0.113.6 " }))).toBe("203.0.113.6");
    expect(getClientIp(req({ "x-real-ip": "203.0.113.7" }))).toBe("203.0.113.7");
    expect(getClientIp(req({ "x-forwarded-for": "203.0.113.8", "x-real-ip": "203.0.113.9" }))).toBe("203.0.113.8");
    expect(getClientIp(req())).toBe("unknown");
  });

  it("fails closed when the store errors: refused, retry in 30 seconds", async () => {
    store.fail = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await checkRateLimit(req({ "x-forwarded-for": "192.0.2.50" }), {
      action: "auth:sign-in",
      maxRequests: 5,
      windowSeconds: 60,
    });
    expect(res.allowed).toBe(false);
    expect(res.remaining).toBe(0);
    expect(res.retryAfter).toBe(30);
    expect(rateLimitResponse(res).status).toBe(429);
  });

  it("never creates its table at runtime", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0); // force the opportunistic cleanup too
    await checkRateLimit(req({ "x-forwarded-for": "192.0.2.60" }), {
      action: "ddl-check",
      maxRequests: 5,
      windowSeconds: 60,
    });
    expect(store.sql.length).toBeGreaterThanOrEqual(2);
    for (const sql of store.sql) {
      expect(sql).not.toMatch(/CREATE\s+TABLE/i);
      expect(sql).not.toMatch(/CREATE\s+INDEX/i);
    }
  });

  it("is bypassed in tests unless a test asks for it (and then never touches the store)", async () => {
    const res = await checkRateLimit(req({ "x-forwarded-for": "192.0.2.70" }, { limited: false }), {
      action: "bypass",
      maxRequests: 1,
      windowSeconds: 60,
    });
    expect(res.allowed).toBe(true);
    expect(store.keys).toHaveLength(0);
  });

  it("/api/v1/auth/sign-in refuses the 31st attempt from one address with 429, before any password check", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const attempt = (i: number) =>
      signInRoute(
        new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "203.0.113.99",
            "x-test-rate-limit": "1",
          },
          // A different account each time: only the per-address limit applies.
          body: JSON.stringify({ email: `victim${i}@example.invalid`, password: `wrong-${i}` }),
        }),
      );

    for (let i = 0; i < 30; i += 1) {
      const res = await attempt(i);
      expect(res.status).toBe(401);
    }
    expect(signInCalls.count).toBe(30);

    const blocked = await attempt(30);
    const body = await blocked.json();
    expect(blocked.status).toBe(429);
    expect(body).toMatchObject({ ok: false, code: "RATE_LIMIT_EXCEEDED" });
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    // Refused before the password was ever tried.
    expect(signInCalls.count).toBe(30);
  });

  it("/api/v1/auth/sign-in limits guesses at one account from many addresses", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const attempt = (i: number) =>
      signInRoute(
        new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": `198.51.100.${i + 1}`,
            "x-test-rate-limit": "1",
          },
          body: JSON.stringify({ email: "Target@Example.invalid", password: `guess-${i}` }),
        }),
      );
    for (let i = 0; i < 10; i += 1) expect((await attempt(i)).status).toBe(401);
    expect((await attempt(10)).status).toBe(429);
  });
});
