import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export interface RateLimitOptions {
  action: string;
  maxRequests: number;
  windowSeconds: number;
  identifier?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number; // Unix timestamp in seconds
  retryAfter: number; // Seconds until reset
}

/**
 * The client's address, best effort.
 *
 * NOT a security boundary: the first X-Forwarded-For entry is whatever the
 * caller sent, so a per-address limit only slows casual abuse. Which hop our
 * host's proxy vouches for is unverified, and guessing wrong would put every
 * visitor behind one shared key. Routes that guard accounts therefore ALSO
 * limit per account (the `identifier` option), which a caller can't vary.
 */
export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  return "unknown";
}

/** Keys are stored hashed: the table never holds an IP address or an email. */
function hashedKey(action: string, identifier: string): string {
  return `${action}:${createHash("sha256").update(identifier.toLowerCase()).digest("hex")}`;
}

/**
 * Distributed atomic sliding-window rate limit check.
 * Uses PostgreSQL as the shared distributed state store, with Upstash Redis support
 * when UPSTASH_REDIS_REST_URL is configured.
 */
export async function checkRateLimit(
  req: NextRequest,
  options: RateLimitOptions
): Promise<RateLimitResult> {
  const { action, maxRequests, windowSeconds } = options;
  const key = hashedKey(action, options.identifier || getClientIp(req));
  const now = Date.now();
  const resetAtMs = now + windowSeconds * 1000;
  const resetAtDate = new Date(resetAtMs);

  // Allow test runners to bypass rate limiting unless explicitly testing it
  if (
    process.env.NODE_ENV === "test" &&
    req.headers.get("x-test-rate-limit") !== "1"
  ) {
    return {
      allowed: true,
      limit: maxRequests,
      remaining: maxRequests - 1,
      resetAt: Math.ceil(resetAtMs / 1000),
      retryAfter: 0,
    };
  }

  // Optional Upstash Redis Branch if configured
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (upstashUrl && upstashToken) {
    try {
      const redisRes = await fetch(`${upstashUrl}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstashToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          ["INCR", key],
          ["EXPIRE", key, windowSeconds, "NX"],
          ["TTL", key],
        ]),
      });
      if (redisRes.ok) {
        const results = await redisRes.json();
        const count = results[0]?.result || 1;
        const ttl = results[2]?.result || windowSeconds;
        const allowed = count <= maxRequests;
        return {
          allowed,
          limit: maxRequests,
          remaining: Math.max(0, maxRequests - count),
          resetAt: Math.ceil(now / 1000) + ttl,
          retryAfter: allowed ? 0 : ttl,
        };
      }
    } catch (redisErr) {
      console.warn("[RateLimiter] Upstash Redis check failed, falling back to PostgreSQL:", redisErr);
    }
  }

  // Primary Distributed Engine: PostgreSQL Atomic Sliding-Window.
  // The table comes from a migration (20261026120000_rate_limit_entries_and_rls).
  try {
    const db = getDb();

    // Atomic insert-or-update with sliding window reset
    const rows = await db.$queryRawUnsafe<Array<{ count: number; reset_at: Date }>>(
      `
      INSERT INTO rate_limit_entries (key, count, reset_at, updated_at)
      VALUES ($1, 1, $2, NOW())
      ON CONFLICT (key) DO UPDATE
      SET count = CASE
                    WHEN rate_limit_entries.reset_at <= NOW() THEN 1
                    ELSE rate_limit_entries.count + 1
                  END,
          reset_at = CASE
                       WHEN rate_limit_entries.reset_at <= NOW() THEN $2
                       ELSE rate_limit_entries.reset_at
                     END,
          updated_at = NOW()
      RETURNING count, reset_at;
      `,
      key,
      resetAtDate
    );

    const row = rows[0];
    const currentCount = row ? Number(row.count) : 1;
    const rowResetAtMs = row?.reset_at ? new Date(row.reset_at).getTime() : resetAtMs;
    const remainingSeconds = Math.max(1, Math.ceil((rowResetAtMs - now) / 1000));
    const allowed = currentCount <= maxRequests;

    // Opportunistic async cleanup (5% probability)
    if (Math.random() < 0.05) {
      db.$executeRawUnsafe(`DELETE FROM rate_limit_entries WHERE reset_at < NOW() - INTERVAL '1 hour'`)
        .catch(() => null);
    }

    return {
      allowed,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - currentCount),
      resetAt: Math.ceil(rowResetAtMs / 1000),
      retryAfter: allowed ? 0 : remainingSeconds,
    };
  } catch (pgErr) {
    // Fail closed: these limits guard sign-in and sign-up, which need the
    // database anyway. Letting requests through unchecked during an error is
    // exactly when guessing would go unnoticed.
    console.error("[RateLimiter] Rate limit check failed (refusing):", pgErr);
    return {
      allowed: false,
      limit: maxRequests,
      remaining: 0,
      resetAt: Math.ceil((now + 30_000) / 1000),
      retryAfter: 30,
    };
  }
}

/**
 * Generates an HTTP 429 Too Many Requests response with standard RFC 6585 headers.
 */
export function rateLimitResponse(result: RateLimitResult): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      code: "RATE_LIMIT_EXCEEDED",
      error: `Too many requests. Please wait ${result.retryAfter} seconds before trying again.`,
      retryAfter: result.retryAfter,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(result.retryAfter),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": String(result.remaining),
        "X-RateLimit-Reset": String(result.resetAt),
      },
    }
  );
}
