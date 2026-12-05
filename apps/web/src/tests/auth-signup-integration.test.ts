/**
 * Mobile sign-up (POST /api/v1/auth/sign-up) end to end: it CREATES REAL
 * COMPANIES and REAL SUPABASE ACCOUNTS.
 *
 * GATED — NEVER RUN AGAINST PRODUCTION. These run only when
 * FLOWHRMS_TEST_ALLOW_COMPANY_CREATE=1, which must be set only for a
 * disposable database and Supabase project. Without it (and without a
 * database) the whole file skips.
 *
 * Cleanup: the Supabase accounts these tests create are deleted in
 * afterAll (test-created identities). The companies, owners and
 * memberships are LEFT in place: their consent records (append-only) and
 * audit events (never deleted) refer to them, and deleting a company is not
 * something a test may do. On a disposable database that is harmless.
 *
 * The refusals that create nothing (an existing address, missing fields)
 * run ungated in auth-tenant-isolation-integration.test.ts.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
const HAS_DB = Boolean(process.env.DATABASE_URL);
const ALLOW_COMPANY_CREATE = process.env.FLOWHRMS_TEST_ALLOW_COMPANY_CREATE === "1";

vi.mock("server-only", () => ({}));
// No verification emails to made-up addresses.
vi.mock("@/lib/signup/owner-verification", () => ({ sendOwnerVerification: vi.fn(async () => {}) }));

import { getDb } from "@/lib/db";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { POST as signUpRoute } from "@/app/api/v1/auth/sign-up/route";
import { throwawayEmail, uniqueTestMobile } from "./integration-fixtures";

const signUp = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  signUpRoute(
    new NextRequest("http://localhost:3000/api/v1/auth/sign-up", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );

/** Ten digits, unlikely to be anyone's. */
const testMobile = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

describe.skipIf(!HAS_DB || !ALLOW_COMPANY_CREATE)(
  "Sign-up creates companies (DISPOSABLE DATABASE ONLY — creates real companies and Supabase accounts)",
  () => {
    /** Addresses whose Supabase accounts this file created. */
    const createdAccounts: string[] = [];

    afterAll(async () => {
      if (createdAccounts.length === 0) return;
      const admin = getSupabaseAdmin();
      const users = await getDb().user.findMany({
        where: { email: { in: createdAccounts } },
        select: { authUserId: true },
      });
      for (const u of users) {
        if (u.authUserId) await admin?.auth.admin.deleteUser(u.authUserId);
      }
    });

    it("1. A genuinely new address registers and creates a company it owns", async () => {
      const db = getDb();
      const email = throwawayEmail("signup-new");
      createdAccounts.push(email);
      const companyName = `zz-it Synth Corp ${randomUUID().slice(0, 8)}`;

      const res = await signUp({
        companyName,
        fullName: "Synthetic Founder",
        email,
        mobileNumber: testMobile(),
        password: "TestPassword2026!#",
        dpdpConsent: true,
      });
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.user.email).toBe(email);
      expect(data.user.role).toBe("Owner");

      expect((await db.tenant.findUnique({ where: { id: data.tenant.id } }))?.name).toBe(companyName);
      const user = await db.user.findUnique({
        where: { email },
        include: { memberships: { include: { role: true } } },
      });
      expect(user?.authUserId).toBeTruthy();
      expect(user?.memberships).toHaveLength(1);
      expect(user?.memberships[0].tenantId).toBe(data.tenant.id);
      expect(user?.memberships[0].role.key).toBe("OWNER");
      expect(user?.memberships[0].status).toBe("ACTIVE");
    });

    it("4. A signed-in user adding a company keeps their own identity", async () => {
      const db = getDb();
      const email = throwawayEmail("signup-second");
      // Linked to a made-up sign-in id: no Supabase account is created here.
      const user = await db.user.create({
        data: { phone: uniqueTestMobile(), email, displayName: "Legit Owner", authUserId: randomUUID(), status: "ACTIVE" },
      });

      const res = await signUp(
        {
          companyName: `zz-it Second Venture ${randomUUID().slice(0, 8)}`,
          fullName: "Legit Owner",
          email,
          password: "IgnoredBecauseAuthenticated123!",
          dpdpConsent: true,
        },
        { Authorization: `Bearer test-token:${user.id}` },
      );
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.user.id).toBe(user.id);
      expect(data.user.email).toBe(email);
      expect(await db.tenantMembership.findFirst({ where: { tenantId: data.tenant.id, userId: user.id } })).not.toBeNull();
      expect(await db.user.count({ where: { email: { equals: email, mode: "insensitive" } } })).toBe(1);
    });

    it("7. Two simultaneous sign-ups for one address create one user with one company", async () => {
      const db = getDb();
      const email = throwawayEmail("signup-concurrent");
      createdAccounts.push(email);
      const mobile = testMobile();
      const body = {
        companyName: `zz-it Concurrent Co ${randomUUID().slice(0, 8)}`,
        fullName: "Concurrent Founder",
        email,
        mobileNumber: mobile,
        password: "ConcurrentPass123!",
        dpdpConsent: true,
      };
      const [r1, r2] = await Promise.all([signUp(body), signUp(body)]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses[0]).toBe(200);
      expect([400, 409, 500]).toContain(statuses[1]);

      const users = await db.user.findMany({ where: { email } });
      expect(users).toHaveLength(1);
      expect(await db.tenantMembership.count({ where: { userId: users[0].id } })).toBe(1);
    });
  },
);
