/**
 * Adding an email to a mobile-only account, confirmed by a link. The database
 * is a small in-memory fake; Supabase admin, mail, the limiter and audit are
 * mocked. Made-up data only.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSession } from "@/lib/auth/types";


const h = vi.hoisted(() => ({
  users: [] as Array<{ id: string; email: string | null; authUserId: string | null; displayName: string; status: string }>,
  updateUserById: vi.fn(async (..._a: unknown[]): Promise<{ error: unknown }> => ({ error: null })),
  sendMail: vi.fn(async (..._a: unknown[]): Promise<{ sent: boolean }> => ({ sent: true })),
  audit: vi.fn(async (..._a: unknown[]) => {}),
  systemAudit: vi.fn(async (..._a: unknown[]) => {}),
  limit: vi.fn(async (..._a: unknown[]) => ({ allowed: true, limit: 5, remaining: 4, resetAt: 0, retryAfter: 0 })),
  adminOn: true,
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => h.users.find((u) => u.id === where.id) ?? null,
      findFirst: async ({ where }: { where: { email?: { equals: string }; id?: { not: string } } }) =>
        h.users.find(
          (u) =>
            u.email?.toLowerCase() === where.email?.equals.toLowerCase() && u.id !== where.id?.not,
        ) ?? null,
      updateMany: async ({ where, data }: { where: { id: string }; data: { email: string } }) => {
        const u = h.users.find((x) => x.id === where.id);
        const hidden = !u?.email || u.email.endsWith("@no-email.flowhrms.invalid");
        if (!u || !hidden) return { count: 0 };
        u.email = data.email;
        return { count: 1 };
      },
    },
    tenantMembership: { findFirst: async () => ({ tenantId: "t1" }) },
  }),
}));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: h.audit, recordSystemAuditEvent: h.systemAudit }));
vi.mock("@/lib/security/rate-limiter", () => ({ checkRateLimit: h.limit }));
vi.mock("@/lib/email/send", () => ({ sendMail: h.sendMail }));
vi.mock("@/lib/invites/deliver", () => ({ appOrigin: async () => "https://hrms.example.test" }));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => (h.adminOn ? { auth: { admin: { updateUserById: h.updateUserById } } } : null),
}));

import {
  EMAIL_CONFIRM_LIMIT,
  confirmEmail,
  readEmailConfirmToken,
  requestEmailConfirmation,
  signEmailConfirmToken,
} from "@/lib/account/email-confirm";

const HIDDEN = "u1@no-email.flowhrms.invalid";
const DAY = 24 * 60 * 60 * 1000;

function session(over: Partial<AppSession> = {}): AppSession {
  return {
    source: "supabase",
    user: { id: "u1", displayName: "Asha Example", email: HIDDEN },
    tenant: { id: "t1", timezone: "Asia/Kolkata" },
    ...over,
  } as unknown as AppSession;
}

beforeEach(() => {
  process.env.SUPABASE_SECRET_KEY = "sb_secret_example_key_for_tests";
  h.users = [
    { id: "u1", email: HIDDEN, authUserId: "a1", displayName: "Asha Example", status: "ACTIVE" },
    { id: "u2", email: "taken@example.com", authUserId: "a2", displayName: "Other Person", status: "ACTIVE" },
  ];
  h.adminOn = true;
  h.updateUserById.mockClear();
  h.updateUserById.mockResolvedValue({ error: null });
  h.sendMail.mockClear();
  h.sendMail.mockResolvedValue({ sent: true });
  h.audit.mockClear();
  h.systemAudit.mockClear();
  h.limit.mockClear();
  h.limit.mockResolvedValue({ allowed: true, limit: 5, remaining: 4, resetAt: 0, retryAfter: 0 });
});

describe("the confirmation token", () => {
  it("round-trips the person and the email (lower-cased)", () => {
    const token = signEmailConfirmToken({ userId: "u1", email: "New@Example.com" });
    expect(readEmailConfirmToken(token)).toEqual({ userId: "u1", email: "new@example.com" });
  });

  it("lasts 24 hours and not a moment longer", () => {
    const now = 1_800_000_000_000;
    const token = signEmailConfirmToken({ userId: "u1", email: "a@example.com", now });
    expect(readEmailConfirmToken(token, now + DAY - 1)).not.toBeNull();
    expect(readEmailConfirmToken(token, now + DAY)).toBeNull();
  });

  it("refuses a token whose payload or signature was changed", () => {
    const token = signEmailConfirmToken({ userId: "u1", email: "a@example.com" });
    const [payload, sig] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), e: "evil@example.com" }),
    ).toString("base64url");
    expect(readEmailConfirmToken(`${forged}.${sig}`)).toBeNull();
    expect(readEmailConfirmToken(`${payload}.${sig.slice(0, -2)}AA`)).toBeNull();
    expect(readEmailConfirmToken("nonsense")).toBeNull();
    expect(readEmailConfirmToken("")).toBeNull();
  });

  it("refuses a token signed for another purpose", () => {
    const token = signEmailConfirmToken({ userId: "u1", email: "a@example.com" });
    const [payload] = token.split(".");
    const otherKey = createHmac("sha256", process.env.SUPABASE_SECRET_KEY!).update("password-reset-v1").digest();
    const sig = createHmac("sha256", otherKey).update(payload).digest("base64url");
    expect(readEmailConfirmToken(`${payload}.${sig}`)).toBeNull();
  });

  it("refuses a token made with a different secret", () => {
    const token = signEmailConfirmToken({ userId: "u1", email: "a@example.com" });
    process.env.SUPABASE_SECRET_KEY = "another_secret";
    expect(readEmailConfirmToken(token)).toBeNull();
  });
});

describe("asking for a confirmation email", () => {
  it("sends a link to the typed email and keeps the email out of the audit", async () => {
    const res = await requestEmailConfirmation(session(), " New@Example.com ");
    expect(res).toEqual({ ok: true });
    expect(h.sendMail).toHaveBeenCalledTimes(1);
    const mail = h.sendMail.mock.calls[0][0] as { to: string; text: string; html: string };
    expect(mail.to).toBe("new@example.com");
    const link = mail.text.match(/https:\/\/hrms\.example\.test\/confirm-email\?t=[\w.%-]+/)?.[0];
    expect(link).toBeTruthy();
    const token = decodeURIComponent(link!.split("t=")[1]);
    expect(readEmailConfirmToken(token)).toEqual({ userId: "u1", email: "new@example.com" });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("example.com");
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(token);
  });

  it("limits to 5 emails per person per hour", async () => {
    expect(EMAIL_CONFIRM_LIMIT).toEqual({ maxRequests: 5, windowSeconds: 3600 });
    h.limit.mockResolvedValueOnce({ allowed: false, limit: 5, remaining: 0, resetAt: 0, retryAfter: 100 });
    const res = await requestEmailConfirmation(session(), "new@example.com");
    expect(res).toMatchObject({ ok: false, code: "limit" });
    expect(h.sendMail).not.toHaveBeenCalled();
    expect(h.limit.mock.calls[0][1]).toMatchObject({ identifier: "u1", maxRequests: 5, windowSeconds: 3600 });
  });

  it("refuses someone who already has a real email", async () => {
    h.users[0].email = "mine@example.com";
    const res = await requestEmailConfirmation(session(), "new@example.com");
    expect(res.ok).toBe(false);
    expect(h.sendMail).not.toHaveBeenCalled();
  });

  it("refuses an email already in use, without saying whose", async () => {
    const taken = await requestEmailConfirmation(session(), "Taken@Example.com");
    const bad = await requestEmailConfirmation(session(), "not an email");
    expect(taken).toMatchObject({ ok: false, code: "taken" });
    expect(JSON.stringify(taken)).not.toMatch(/taken@|Other Person|in use|already/i);
    expect(bad).toMatchObject({ ok: false, code: "invalid" });
    expect(h.sendMail).not.toHaveBeenCalled();
  });

  it("refuses support and preview sessions", async () => {
    const a = await requestEmailConfirmation(session({ source: "dev-fixture" } as never), "new@example.com");
    const b = await requestEmailConfirmation(session({ support: { sessionId: "s", platformUserId: "p" } } as never), "new@example.com");
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(false);
    expect(h.sendMail).not.toHaveBeenCalled();
  });

  it("says so when the email could not be sent", async () => {
    h.sendMail.mockResolvedValueOnce({ sent: false });
    const res = await requestEmailConfirmation(session(), "new@example.com");
    expect(res).toMatchObject({ ok: false, code: "send" });
  });
});

describe("opening the link", () => {
  const token = () => signEmailConfirmToken({ userId: "u1", email: "new@example.com" });

  it("sets the email on the user row and on the sign-in account, and audits it", async () => {
    const res = await confirmEmail(token());
    expect(res).toEqual({ ok: true });
    expect(h.users[0].email).toBe("new@example.com");
    expect(h.updateUserById).toHaveBeenCalledWith("a1", { email: "new@example.com", email_confirm: true });
    expect(h.systemAudit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.systemAudit.mock.calls)).not.toContain("new@example.com");
    expect(h.systemAudit.mock.calls[0][1]).toMatchObject({ action: "account.email_added", entityId: "u1" });
  });

  it("refuses a bad or expired token with the one generic answer", async () => {
    const a = await confirmEmail("garbage");
    const b = await confirmEmail(signEmailConfirmToken({ userId: "u1", email: "new@example.com", now: Date.now() - 2 * DAY }));
    expect(a).toEqual(b);
    expect(a.ok).toBe(false);
    expect(h.updateUserById).not.toHaveBeenCalled();
  });

  it("refuses when the email was taken meanwhile, and says the same as for a bad link", async () => {
    h.users[1].email = "new@example.com";
    const taken = await confirmEmail(token());
    const bad = await confirmEmail("garbage");
    expect(taken).toEqual(bad);
    expect(h.updateUserById).not.toHaveBeenCalled();
    expect(h.users[0].email).toBe(HIDDEN);
  });

  it("refuses when the person got a real email meanwhile", async () => {
    h.users[0].email = "mine@example.com";
    const res = await confirmEmail(token());
    expect(res.ok).toBe(false);
    expect(h.updateUserById).not.toHaveBeenCalled();
    expect(h.users[0].email).toBe("mine@example.com");
  });

  it("only an ACTIVE person can confirm: suspended, invited and deleted get the generic answer", async () => {
    const bad = await confirmEmail("garbage");
    for (const status of ["SUSPENDED", "INACTIVE", "DELETED"]) {
      h.users[0].status = status;
      expect(await confirmEmail(token())).toEqual(bad);
    }
    expect(h.updateUserById).not.toHaveBeenCalled();
    expect(h.users[0].email).toBe(HIDDEN);
  });

  it("an address the sign-in service already holds gets the generic answer, not 'try again'", async () => {
    h.updateUserById.mockResolvedValueOnce({ error: { message: "A user with this email address has already been registered" } });
    const res = await confirmEmail(token());
    expect(res).toEqual(await confirmEmail("garbage"));
    expect(h.users[0].email).toBe(HIDDEN);
    expect(h.systemAudit).not.toHaveBeenCalled();
  });

  it("changes nothing when the sign-in account refuses", async () => {
    h.updateUserById.mockResolvedValueOnce({ error: { message: "nope" } });
    const res = await confirmEmail(token());
    expect(res.ok).toBe(false);
    expect(h.users[0].email).toBe(HIDDEN);
    expect(h.systemAudit).not.toHaveBeenCalled();
  });

  it("puts the sign-in address back when the user row could not be written", async () => {
    // The row stopped being hidden between the check and the write.
    const original = h.users[0];
    h.updateUserById.mockImplementationOnce(async () => {
      original.email = "race@example.com";
      return { error: null };
    });
    const res = await confirmEmail(token());
    expect(res.ok).toBe(false);
    expect(h.updateUserById).toHaveBeenLastCalledWith("a1", { email: HIDDEN, email_confirm: true });
  });
});
