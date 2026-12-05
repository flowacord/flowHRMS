/**
 * Password reset: the admin's WhatsApp link and the SMS code (switched off).
 *
 * The database is a small in-memory fake; Supabase, SMS, email, the rate
 * limiter and audit are mocked. What matters here: a link works once and for
 * 24 hours, only the right admin gets the number-bearing URL, the audit never
 * holds the link, and the SMS path never tells anyone which numbers exist.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };

const state = vi.hoisted(() => ({
  resets: [] as Array<Record<string, unknown> & { id: string }>,
  users: [] as Array<Record<string, unknown> & { id: string }>,
  memberships: [] as Array<Record<string, unknown> & { id: string }>,
  afterQueue: [] as Array<() => Promise<void> | void>,
  logs: [] as unknown[][],
  session: null as unknown,
  allowed: true,
  scope: "all" as "all" | Set<string>,
  updateUserById: vi.fn(),
  endSessions: vi.fn(async () => {}),
  sendMail: vi.fn(),
  sendOtpSms: vi.fn(),
  audit: vi.fn<(s: unknown, i: unknown) => Promise<void>>(async () => {}),
  systemAudit: vi.fn<(t: unknown, i: unknown) => Promise<void>>(async () => {}),
  limit: vi.fn(),
  seq: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => Promise<void> | void) => {
    state.afterQueue.push(fn);
  },
}));
vi.mock("@/lib/authz/guard", () => ({
  checkAccess: async () => ({
    session: state.session,
    decision: state.allowed ? { allowed: true } : { allowed: false, message: "No." },
  }),
}));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: async () => state.scope }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: state.audit, recordSystemAuditEvent: state.systemAudit }));
vi.mock("@/lib/employees/leaving", () => ({ endSessions: state.endSessions }));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => ({ auth: { admin: { updateUserById: state.updateUserById } } }),
}));
vi.mock("@/lib/email/send", () => ({ sendMail: state.sendMail }));
vi.mock("@/lib/invites/deliver", () => ({ appOrigin: async () => "https://hrms.example.test" }));
vi.mock("@/lib/sms/msg91", () => ({
  smsResetConfigured: () => process.env.MSG91_AUTH_KEY === "k",
  resetTemplateId: () => "tpl-reset",
  sendOtpSms: state.sendOtpSms,
}));
vi.mock("@/lib/security/rate-limiter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/security/rate-limiter")>()),
  checkRateLimit: state.limit,
}));

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "AND") return true;
    const value = row[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("gt" in c) return (value as Date) > (c.gt as Date);
      if ("gte" in c) return (value as number) >= (c.gte as number);
      if ("lt" in c) return (value as number) < (c.lt as number);
      if ("not" in c) return value !== c.not;
      return false;
    }
    return value === cond;
  });
}

function applyData(row: Row, data: Record<string, unknown>) {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === "object" && "increment" in (v as object)) {
      row[k] = (row[k] as number) + (v as { increment: number }).increment;
    } else row[k] = v;
  }
}

vi.mock("@/lib/db", () => {
  const db = {
    passwordReset: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (state.resets.some((r) => r.tokenHash === data.tokenHash)) throw new Error("unique");
        const row = { id: `pr-${++state.seq}`, attempts: 0, usedAt: null, createdAt: new Date(), ...data };
        state.resets.push(row as never);
        return row;
      },
      findUnique: async ({ where }: { where: Record<string, unknown> }) =>
        state.resets.find((r) => matches(r, where)) ?? null,
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        [...state.resets].reverse().find((r) => matches(r, where)) ?? null,
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const hit = state.resets.filter((r) => matches(r, where));
        hit.forEach((r) => applyData(r, data));
        return { count: hit.length };
      },
    },
    user: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        state.users.find((u) => matches(u, where)) ?? null,
      findUnique: async ({ where }: { where: Record<string, unknown> }) =>
        state.users.find((u) => matches(u, where)) ?? null,
    },
    role: { findMany: async () => [] },
    tenantMembership: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        state.memberships.find((m) => matches(m, where)) ?? null,
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        state.memberships.filter((m) => matches(m, where)),
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return { getDb: () => db };
});

import { whatsappResetUrl } from "@/lib/invites/whatsapp";
import {
  adminResetRefusal,
  completeResetAction,
  completeSmsResetAction,
  createAdminResetLinkAction,
  requestSmsResetAction,
  smsResetEnabled,
} from "@/lib/auth/password-reset";

const ROLES = ["OWNER", "SUPER_ADMIN", "ADMIN", "HR", "MANAGER", "TEAM_LEADER", "EMPLOYEE", "VIEWER"];
const RANK: Record<string, number> = { VIEWER: 0, EMPLOYEE: 0, TEAM_LEADER: 1, MANAGER: 2, HR: 2, ADMIN: 3, SUPER_ADMIN: 4, OWNER: 5 };
const GOOD = "Sunrise2026";
const EXPIRED = "This link has expired or was already used.";
const WRONG_CODE = "Wrong or expired code.";

function sessionFor(roleKey: string, userId = "admin-1") {
  return {
    user: { id: userId, displayName: "Admin", email: "a@x.test", isPlatformAdmin: false },
    tenant: { id: "t1", name: "Acme Traders", timezone: "Asia/Kolkata" },
    membership: { id: "m-admin", roleKey },
    permissions: new Set(["employees.manage"]),
    source: "session",
  };
}

async function flush() {
  const q = state.afterQueue.splice(0);
  for (const fn of q) await fn();
}
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const tokenFrom = (url: string) => decodeURIComponent(/https:\/\/hrms\.example\.test\/reset\?t=([^&\s]+)/.exec(decodeURIComponent(url.split("?text=")[1]!))![1]!);

beforeEach(() => {
  state.logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
      state.logs.push(a);
    });
  }
  state.afterQueue = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
  state.resets = [];
  state.seq = 0;
  state.allowed = true;
  state.scope = "all";
  state.session = sessionFor("HR");
  state.users = [
    { id: "u-pri", phone: "+919876543210", email: null, displayName: "Priya Nair", status: "ACTIVE", authUserId: "auth-pri" },
    { id: "u-ravi", phone: "+918765432109", email: "ravi@example.com", displayName: "Ravi", status: "ACTIVE", authUserId: "auth-ravi" },
  ];
  state.users[0]!.isPlatformAdmin = false;
  state.memberships = [
    { id: "m-pri", userId: "u-pri", tenantId: "t1", status: "ACTIVE", user: state.users[0], role: { key: "EMPLOYEE" } },
  ];
  state.updateUserById.mockReset().mockResolvedValue({ error: null });
  state.sendMail.mockReset().mockResolvedValue({ sent: true });
  state.sendOtpSms.mockReset().mockResolvedValue({ sent: true });
  state.audit.mockClear();
  state.systemAudit.mockClear();
  state.endSessions.mockClear();
  state.limit.mockReset().mockResolvedValue({ allowed: true, limit: 3, remaining: 2, resetAt: 0, retryAfter: 0 });
  process.env.SMS_RESET_ENABLED = "on";
  process.env.MSG91_AUTH_KEY = "k";
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.SMS_RESET_ENABLED;
  delete process.env.MSG91_AUTH_KEY;
});

describe("adminResetRefusal", () => {
  for (const actorRoleKey of ROLES) {
    for (const targetRoleKey of ROLES) {
      for (const self of [false, true]) {
        const allowedRole = ["OWNER", "SUPER_ADMIN", "ADMIN", "HR"].includes(actorRoleKey);
        const expectedOk = allowedRole && !self && RANK[targetRoleKey]! <= RANK[actorRoleKey]!;
        it(`${actorRoleKey} on ${targetRoleKey}${self ? " (self)" : ""} -> ${expectedOk ? "allowed" : "refused"}`, () => {
          const r = adminResetRefusal({
            actorUserId: "a",
            targetUserId: self ? "a" : "b",
            actorRoleKey,
            targetRoleKey,
          });
          expect(r === null).toBe(expectedOk);
          if (!expectedOk) expect(typeof r).toBe("string");
        });
      }
    }
  }
});

describe("createAdminResetLinkAction", () => {
  it("makes a 24 h link, stores only its hash, and returns a wa.me address for the person's number", async () => {
    const res = await createAdminResetLinkAction("m-pri");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.whatsappUrl.startsWith("https://wa.me/919876543210?text=")).toBe(true);
    const token = tokenFrom(res.whatsappUrl);
    expect(state.resets).toHaveLength(1);
    const row = state.resets[0]!;
    expect(row.kind).toBe("LINK");
    expect(row.tokenHash).toBe(sha(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect((row.expiresAt as Date).getTime() - Date.now()).toBe(24 * 3600 * 1000);
    expect(res.emailed).toBe(false);
    expect(state.sendMail).not.toHaveBeenCalled();
  });

  it("a new link invalidates the older unused one", async () => {
    const a = await createAdminResetLinkAction("m-pri");
    const b = await createAdminResetLinkAction("m-pri");
    if (!a.ok || !b.ok) throw new Error("expected ok");
    expect(await completeResetAction({ token: tokenFrom(a.whatsappUrl), password: GOOD })).toEqual({ ok: false, error: EXPIRED });
    expect(await completeResetAction({ token: tokenFrom(b.whatsappUrl), password: GOOD })).toEqual({ ok: true });
  });

  it("emails the link too only when the person has a real email", async () => {
    state.users[0]!.email = "priya@example.com";
    const res = await createAdminResetLinkAction("m-pri");
    expect(res.ok && res.emailed).toBe(true);
    expect(state.sendMail).toHaveBeenCalledTimes(1);
    expect(state.sendMail.mock.calls[0]![0].to).toBe("priya@example.com");
  });

  it("never mails a hidden .invalid address", async () => {
    state.users[0]!.email = "u-pri@no-email.flowhrms.invalid";
    const res = await createAdminResetLinkAction("m-pri");
    expect(res.ok && res.emailed).toBe(false);
    expect(state.sendMail).not.toHaveBeenCalled();
  });

  it("audit never contains the link, token or number", async () => {
    const res = await createAdminResetLinkAction("m-pri");
    if (!res.ok) throw new Error("expected ok");
    const token = tokenFrom(res.whatsappUrl);
    expect(state.audit).toHaveBeenCalledTimes(1);
    const call = state.audit.mock.calls[0]!;
    expect((call[1] as { action: string }).action).toBe("user.password_reset_link_created");
    const dump = JSON.stringify(call[1]);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain("/reset");
    expect(dump).not.toContain("9876543210");
    expect(dump).not.toContain("wa.me");
  });

  it("refuses without making anything when the rank rule fails (self, higher rank)", async () => {
    state.session = sessionFor("HR", "u-pri");
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
    state.session = sessionFor("HR");
    (state.memberships[0]!.role as { key: string }).key = "ADMIN";
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
    expect(state.resets).toHaveLength(0);
  });

  it("refuses a manager (cannot see the number) and a person with no sign-in yet", async () => {
    state.session = sessionFor("MANAGER");
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
    state.session = sessionFor("HR");
    state.users[0]!.authUserId = null;
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
    expect(state.resets).toHaveLength(0);
  });

  it("refuses a platform admin, however ordinary they are in this company", async () => {
    state.users[0]!.isPlatformAdmin = true;
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
    expect(state.resets).toHaveLength(0);
  });

  it("refuses someone who outranks the actor in ANY other company, allows equal or lower", async () => {
    state.memberships.push({ id: "m-b", userId: "u-pri", tenantId: "t2", status: "ACTIVE", role: { key: "ADMIN" } });
    const r = await createAdminResetLinkAction("m-pri");
    expect(r).toEqual({ ok: false, error: "You can't send a password reset link for this person." });
    expect(state.resets).toHaveLength(0);
    // HR (rank 2) may reset someone who is a Manager (rank 2) elsewhere
    state.memberships[1]!.role = { key: "MANAGER" };
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(true);
  });

  it("an owner elsewhere is refused for an admin but a SUPPORT membership is ignored", async () => {
    state.memberships.push({ id: "m-s", userId: "u-pri", tenantId: "t3", status: "SUPPORT", role: { key: "OWNER" } });
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(true);
    state.memberships.push({ id: "m-o", userId: "u-pri", tenantId: "t4", status: "ACTIVE", role: { key: "OWNER" } });
    state.session = sessionFor("ADMIN");
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
  });

  it("refuses a deactivated member even when the action is called directly", async () => {
    state.memberships[0]!.status = "DEACTIVATED";
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
    expect(state.resets).toHaveLength(0);
  });

  it("refuses an invited member who hasn't joined: send the invitation instead", async () => {
    state.memberships[0]!.status = "INVITED";
    const r = await createAdminResetLinkAction("m-pri");
    expect(r).toEqual({
      ok: false,
      error: "They haven't joined yet, so there is no password to reset. Send them their invitation instead.",
    });
    expect(state.resets).toHaveLength(0);
  });

  it("refuses when access is denied", async () => {
    state.allowed = false;
    expect((await createAdminResetLinkAction("m-pri")).ok).toBe(false);
  });
});

describe("completeResetAction", () => {
  async function link() {
    const res = await createAdminResetLinkAction("m-pri");
    if (!res.ok) throw new Error("expected ok");
    return tokenFrom(res.whatsappUrl);
  }

  it("link is single use and expires after 24 h", async () => {
    const token = await link();
    expect(await completeResetAction({ token, password: GOOD })).toEqual({ ok: true });
    expect(state.updateUserById).toHaveBeenCalledWith("auth-pri", { password: GOOD });
    expect(state.endSessions).toHaveBeenCalledWith("auth-pri");
    // second use
    expect(await completeResetAction({ token, password: GOOD })).toEqual({ ok: false, error: EXPIRED });

    const t2 = await link();
    vi.setSystemTime(new Date(Date.now() + 24 * 3600 * 1000 + 1000));
    expect(await completeResetAction({ token: t2, password: GOOD })).toEqual({ ok: false, error: EXPIRED });
    expect(state.updateUserById).toHaveBeenCalledTimes(1);
  });

  it("sends the password-changed email after a link reset, only to a real address", async () => {
    const token = await link();
    await completeResetAction({ token, password: GOOD });
    expect(state.sendMail).not.toHaveBeenCalled(); // no email on file
    state.users[0]!.email = "priya@example.com";
    const t2 = await link();
    state.sendMail.mockClear();
    await completeResetAction({ token: t2, password: GOOD });
    // the reset email went with the link; the changed email follows the reset
    expect(state.sendMail.mock.calls.map((c) => c[0].to)).toEqual(["priya@example.com"]);
    state.users[0]!.email = "u-pri@no-email.flowhrms.invalid";
    const t3 = await link();
    state.sendMail.mockClear();
    await completeResetAction({ token: t3, password: GOOD });
    expect(state.sendMail).not.toHaveBeenCalled();
  });

  it("nothing sensitive is ever logged", async () => {
    const token = await link();
    await completeResetAction({ token, password: GOOD });
    await requestSmsResetAction("9876543210");
    await flush();
    const dump = JSON.stringify(state.logs);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(GOOD);
    expect(dump).not.toContain("9876543210");
  });

  it("a double submit sets the password once", async () => {
    const token = await link();
    const [a, b] = await Promise.all([
      completeResetAction({ token, password: GOOD }),
      completeResetAction({ token, password: GOOD }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(state.updateUserById).toHaveBeenCalledTimes(1);
  });

  it("unknown token and weak password get the generic expiry / the rule", async () => {
    expect(await completeResetAction({ token: "nope", password: GOOD })).toEqual({ ok: false, error: EXPIRED });
    const token = await link();
    const weak = await completeResetAction({ token, password: "short" });
    expect(weak.ok).toBe(false);
    // a weak password does not burn the link
    expect(await completeResetAction({ token, password: GOOD })).toEqual({ ok: true });
  });

  it("frees the link again when Supabase refuses the password, with a generic message", async () => {
    const token = await link();
    state.updateUserById.mockResolvedValueOnce({ error: { message: "boom internal detail" } });
    const r = await completeResetAction({ token, password: GOOD });
    expect(r).toEqual({ ok: false, error: "We couldn't set the password just now. Try again in a moment." });
    state.updateUserById.mockRejectedValueOnce(new Error("secret thrown detail"));
    const t2 = await link();
    const r2 = await completeResetAction({ token: t2, password: GOOD });
    expect(JSON.stringify(r2)).not.toContain("secret");
    expect(await completeResetAction({ token: t2, password: GOOD })).toEqual({ ok: true });
  });
});

describe("SMS reset", () => {
  it("smsResetEnabled needs the switch and the MSG91 settings", () => {
    expect(smsResetEnabled()).toBe(true);
    process.env.SMS_RESET_ENABLED = "off";
    expect(smsResetEnabled()).toBe(false);
    process.env.SMS_RESET_ENABLED = "on";
    delete process.env.MSG91_AUTH_KEY;
    expect(smsResetEnabled()).toBe(false);
  });

  it("SMS off → ask-admin for known and unknown numbers alike", async () => {
    delete process.env.SMS_RESET_ENABLED;
    const known = await requestSmsResetAction("98765 43210");
    const unknown = await requestSmsResetAction("9000000001");
    expect(known).toEqual({ ok: true, next: "ask-admin" });
    expect(unknown).toEqual(known);
    expect(state.sendOtpSms).not.toHaveBeenCalled();
    expect(state.resets).toHaveLength(0);
  });

  it("SMS on → code sent only for known numbers, same reply either way", async () => {
    const known = await requestSmsResetAction("9876543210");
    // The reply is back before anything is written or sent.
    expect(state.sendOtpSms).not.toHaveBeenCalled();
    expect(state.resets).toHaveLength(0);
    const unknown = await requestSmsResetAction("9000000001");
    expect(state.afterQueue).toHaveLength(1);
    await flush();
    expect(known).toEqual({ ok: true, next: "code" });
    expect(unknown).toEqual(known);
    expect(state.sendOtpSms).toHaveBeenCalledTimes(1);
    const [mobile10, code] = state.sendOtpSms.mock.calls[0]!;
    expect(mobile10).toBe("9876543210");
    expect(state.sendOtpSms.mock.calls[0]![2]).toEqual({ templateId: "tpl-reset" });
    expect(code).toMatch(/^\d{6}$/);
    expect(state.resets).toHaveLength(1);
    expect(state.resets[0]!.kind).toBe("SMS_CODE");
    expect(JSON.stringify(state.resets[0])).not.toContain(code as string);
    expect((state.resets[0]!.expiresAt as Date).getTime() - Date.now()).toBe(10 * 60 * 1000);
  });

  it("rate limits per identifier (3/15 min) and per IP (10/15 min) under separate names", async () => {
    await requestSmsResetAction("9876543210");
    const calls = state.limit.mock.calls.map((c) => c[1]);
    const acct = calls.find((c) => c.action === "password-reset-sms:account");
    const ip = calls.find((c) => c.action === "password-reset-sms:ip");
    expect(acct).toMatchObject({ maxRequests: 3, windowSeconds: 900, identifier: "+919876543210" });
    expect(ip).toMatchObject({ maxRequests: 10, windowSeconds: 900 });
  });

  it("when limited, nothing is sent and the reply keeps its shape", async () => {
    state.limit.mockResolvedValue({ allowed: false, limit: 3, remaining: 0, resetAt: 0, retryAfter: 60 });
    const r = await requestSmsResetAction("9876543210");
    expect(r).toEqual({ ok: true, next: "code" });
    expect(state.sendOtpSms).not.toHaveBeenCalled();
  });

  async function issuedCode() {
    await requestSmsResetAction("9876543210");
    await flush();
    return state.sendOtpSms.mock.calls.at(-1)![1] as string;
  }

  it("the right code with a good password resets it, once", async () => {
    const code = await issuedCode();
    expect(await completeSmsResetAction({ identifier: "9876543210", code, password: GOOD })).toEqual({ ok: true });
    expect(state.updateUserById).toHaveBeenCalledWith("auth-pri", { password: GOOD });
    expect(state.systemAudit).toHaveBeenCalledTimes(1);
    const a = state.systemAudit.mock.calls[0]![1] as { action: string };
    expect(a.action).toBe("user.password_reset_by_sms");
    expect(JSON.stringify(state.systemAudit.mock.calls[0])).not.toContain(code);
    expect(await completeSmsResetAction({ identifier: "9876543210", code, password: GOOD })).toEqual({ ok: false, error: WRONG_CODE });
  });

  it("fifth wrong code burns it", async () => {
    const code = await issuedCode();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      expect(await completeSmsResetAction({ identifier: "9876543210", code: wrong, password: GOOD })).toEqual({ ok: false, error: WRONG_CODE });
    }
    expect(state.resets[0]!.usedAt).toBeInstanceOf(Date);
    // now even the right code is dead
    expect(await completeSmsResetAction({ identifier: "9876543210", code, password: GOOD })).toEqual({ ok: false, error: WRONG_CODE });
    expect(state.updateUserById).not.toHaveBeenCalled();
  });

  it("four wrong codes still leave the right one working", async () => {
    const code = await issuedCode();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) await completeSmsResetAction({ identifier: "9876543210", code: wrong, password: GOOD });
    expect(await completeSmsResetAction({ identifier: "9876543210", code, password: GOOD })).toEqual({ ok: true });
  });

  it("expires after 10 minutes; unknown numbers get the same answer", async () => {
    const code = await issuedCode();
    vi.setSystemTime(new Date(Date.now() + 10 * 60 * 1000 + 1000));
    expect(await completeSmsResetAction({ identifier: "9876543210", code, password: GOOD })).toEqual({ ok: false, error: WRONG_CODE });
    expect(await completeSmsResetAction({ identifier: "9000000001", code: "123456", password: GOOD })).toEqual({ ok: false, error: WRONG_CODE });
  });

  it("with SMS off nothing completes", async () => {
    const code = await issuedCode();
    delete process.env.SMS_RESET_ENABLED;
    expect(await completeSmsResetAction({ identifier: "9876543210", code, password: GOOD })).toEqual({ ok: false, error: WRONG_CODE });
  });

  it("a new code replaces the older one", async () => {
    const first = await issuedCode();
    const second = await issuedCode();
    if (first !== second) {
      expect(await completeSmsResetAction({ identifier: "9876543210", code: first, password: GOOD })).toEqual({ ok: false, error: WRONG_CODE });
    }
    expect(await completeSmsResetAction({ identifier: "9876543210", code: second, password: GOOD })).toEqual({ ok: true });
  });
});

describe("whatsappResetUrl", () => {
  it("addresses an Indian mobile and carries the link; anything else gives null", () => {
    const url = whatsappResetUrl("+919876543210", "https://h.test/reset?t=abc")!;
    expect(url.startsWith("https://wa.me/919876543210?text=")).toBe(true);
    expect(decodeURIComponent(url.split("?text=")[1]!)).toContain("https://h.test/reset?t=abc");
    for (const bad of [null, undefined, "", "9876543210", "+15551234567"]) expect(whatsappResetUrl(bad, "x")).toBeNull();
  });
});
