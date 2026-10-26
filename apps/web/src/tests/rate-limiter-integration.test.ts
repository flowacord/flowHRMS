/**
 * Rate limiter against the real rate_limit_entries table (made by the
 * migration 20261026120000_rate_limit_entries_and_rls).
 *
 * Writes only counters under keys unique to this run, and deletes exactly
 * those keys afterwards. No company, person or Supabase account is
 * touched. The decision logic itself is covered without a database in
 * rate-limiter.test.ts. Skips itself without a database.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 60_000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);

vi.mock("server-only", () => ({}));

const storedKey = (action: string, identifier: string) =>
  `${action}:${createHash("sha256").update(identifier.toLowerCase()).digest("hex")}`;

describe.skipIf(!HAS_DB)("rate limiter (database)", () => {
  const run = randomUUID().slice(0, 8);
  const keys: string[] = [];

  // Upstash, when configured, would take these requests instead of Postgres.
  const upstash = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
  beforeAll(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  const request = (ip: string) =>
    new NextRequest("http://localhost:3000/api/v1/test", {
      headers: { "x-forwarded-for": ip, "x-test-rate-limit": "1" },
    });

  afterAll(async () => {
    if (upstash.url !== undefined) process.env.UPSTASH_REDIS_REST_URL = upstash.url;
    if (upstash.token !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = upstash.token;
    if (keys.length === 0) return;
    const { getDb } = await import("@/lib/db");
    await getDb().rateLimitEntry.deleteMany({ where: { key: { in: keys } } });
  });

  it("counts within the window, refuses over it, and stores only the hashed key", async () => {
    const { checkRateLimit } = await import("@/lib/security/rate-limiter");
    const { getDb } = await import("@/lib/db");
    const action = `it-rate-${run}`;
    const ip = "192.0.2.21";
    keys.push(storedKey(action, ip));
    const opts = { action, maxRequests: 3, windowSeconds: 60 };

    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await checkRateLimit(request(ip), opts));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
    expect(results[3].retryAfter).toBeGreaterThan(0);
    expect(results[3].retryAfter).toBeLessThanOrEqual(60);

    const row = await getDb().rateLimitEntry.findUnique({ where: { key: storedKey(action, ip) } });
    expect(row?.count).toBe(4);
    // Nothing in the table names the address.
    const leaked = await getDb().rateLimitEntry.count({ where: { key: { contains: ip } } });
    expect(leaked).toBe(0);
  });

  it("keeps separate addresses on separate counters", async () => {
    const { checkRateLimit } = await import("@/lib/security/rate-limiter");
    const action = `it-rate-iso-${run}`;
    const ipA = "192.0.2.31";
    const ipB = "192.0.2.32";
    keys.push(storedKey(action, ipA), storedKey(action, ipB));
    const opts = { action, maxRequests: 2, windowSeconds: 60 };

    await checkRateLimit(request(ipA), opts);
    await checkRateLimit(request(ipA), opts);
    expect((await checkRateLimit(request(ipA), opts)).allowed).toBe(false);

    const fromB = await checkRateLimit(request(ipB), opts);
    expect(fromB.allowed).toBe(true);
    expect(fromB.remaining).toBe(1);
  });
});
