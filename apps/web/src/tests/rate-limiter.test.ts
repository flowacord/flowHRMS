/**
 * Automated Test Suite: Distributed Rate Limiter
 *
 * Verifies:
 * 1. Sequential requests within threshold are allowed and decrement remaining count.
 * 2. Excess requests are rejected with HTTP 429 and standard headers (Retry-After, X-RateLimit-*).
 * 3. Different IPs or actions maintain strictly isolated buckets.
 * 4. Integration with /api/v1/auth/sign-in blocks credential stuffing attacks at the edge.
 */
import { describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 60000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);

vi.mock("server-only", () => ({}));

import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";
import { POST as signInRoute } from "@/app/api/v1/auth/sign-in/route";

const d = describe.skipIf(!HAS_DB);

d("Distributed Rate Limiter Integration Suite", () => {
  it("Scenario 1: Allows requests within threshold and tracks remaining budget", async () => {
    const testIp = `192.168.100.${Math.floor(Math.random() * 200) + 10}`;
    const action = `test-action-${Date.now()}`;

    // Request 1: allowed
    const req1 = new NextRequest("http://localhost:3000/api/v1/test", {
      headers: { "x-forwarded-for": testIp, "x-test-rate-limit": "1" },
    });
    const res1 = await checkRateLimit(req1, {
      action,
      maxRequests: 3,
      windowSeconds: 60,
    });
    expect(res1.allowed).toBe(true);
    expect(res1.remaining).toBe(2);

    // Request 2: allowed
    const res2 = await checkRateLimit(req1, {
      action,
      maxRequests: 3,
      windowSeconds: 60,
    });
    expect(res2.allowed).toBe(true);
    expect(res2.remaining).toBe(1);

    // Request 3: allowed (last one)
    const res3 = await checkRateLimit(req1, {
      action,
      maxRequests: 3,
      windowSeconds: 60,
    });
    expect(res3.allowed).toBe(true);
    expect(res3.remaining).toBe(0);

    // Request 4: REJECTED (threshold exceeded)
    const res4 = await checkRateLimit(req1, {
      action,
      maxRequests: 3,
      windowSeconds: 60,
    });
    expect(res4.allowed).toBe(false);
    expect(res4.remaining).toBe(0);
    expect(res4.retryAfter).toBeGreaterThan(0);

    // Verify 429 response formatting
    const httpResponse = rateLimitResponse(res4);
    const body = await httpResponse.json();
    expect(httpResponse.status).toBe(429);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("RATE_LIMIT_EXCEEDED");
    expect(httpResponse.headers.get("Retry-After")).toBeDefined();
    expect(httpResponse.headers.get("X-RateLimit-Limit")).toBe("3");
    expect(httpResponse.headers.get("X-RateLimit-Remaining")).toBe("0");
  });

  it("Scenario 2: Different IPs have independent, isolated quotas", async () => {
    const subRun = Date.now();
    const action = `isolated-action-${subRun}`;
    const ipA = `10.0.0.1`;
    const ipB = `10.0.0.2`;

    const reqA = new NextRequest("http://localhost:3000/api/v1/test", {
      headers: { "x-forwarded-for": ipA, "x-test-rate-limit": "1" },
    });
    const reqB = new NextRequest("http://localhost:3000/api/v1/test", {
      headers: { "x-forwarded-for": ipB, "x-test-rate-limit": "1" },
    });

    // Exhaust IP A's quota
    for (let i = 0; i < 2; i++) {
      await checkRateLimit(reqA, { action, maxRequests: 2, windowSeconds: 60 });
    }
    const blockedA = await checkRateLimit(reqA, { action, maxRequests: 2, windowSeconds: 60 });
    expect(blockedA.allowed).toBe(false);

    // IP B must remain unaffected and allowed
    const allowedB = await checkRateLimit(reqB, { action, maxRequests: 2, windowSeconds: 60 });
    expect(allowedB.allowed).toBe(true);
    expect(allowedB.remaining).toBe(1);
  });

  it("Scenario 3: /api/v1/auth/sign-in blocks brute-force credential stuffing", async () => {
    const attackIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;

    // Send 5 rapid sign-in requests
    for (let i = 0; i < 5; i++) {
      const req = new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": attackIp,
          "x-test-rate-limit": "1",
        },
        body: JSON.stringify({
          email: "victim@example.com",
          password: `wrong-pass-${i}`,
        }),
      });
      const res = await signInRoute(req);
      // First 5 requests reach application validation (return 400, 401, or 500)
      expect(res.status).not.toBe(429);
    }

    // 6th sign-in request from same IP MUST be intercepted and returned as 429
    const blockedReq = new NextRequest("http://localhost:3000/api/v1/auth/sign-in", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": attackIp,
        "x-test-rate-limit": "1",
      },
      body: JSON.stringify({
        email: "victim@example.com",
        password: "another-guess",
      }),
    });
    const blockedRes = await signInRoute(blockedReq);
    const blockedData = await blockedRes.json();

    expect(blockedRes.status).toBe(429);
    expect(blockedData.ok).toBe(false);
    expect(blockedData.code).toBe("RATE_LIMIT_EXCEEDED");
    expect(blockedRes.headers.get("Retry-After")).toBeDefined();
  });
});
