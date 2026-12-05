/**
 * The phone app's thin routes for mobile numbers (spec 2026-12-05-mobile-number,
 * Task 12): number-change requests (list, raise, decide), forgot password
 * (ask, finish with a code), the admin's reset link, and the employees list's
 * per-person flags and server-side search.
 *
 * Proven here: a signed-out call is refused (401) before anything runs; each
 * route hands over to the shared service / action with what the session says
 * (never what the body claims about who is asking); refusals come back with
 * the service's own words; and no response carries a full number.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const FULL = "+917000000077";
const DIGITS = "7000000077";
const REQ_ID = "11111111-1111-4111-8111-111111111111";
const MEMBER_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_USER = "33333333-3333-4333-8333-333333333333";

const h = vi.hoisted(() => {
  const db = {
    role: { findMany: vi.fn(async () => []) },
    tenantMembership: { findMany: vi.fn() },
    attendanceRecord: { findMany: vi.fn() },
  };
  const session = {
    tenant: { id: "t1", timezone: "Asia/Kolkata" },
    user: { id: "u1", displayName: "Me", email: "me@example.com", isPlatformAdmin: false },
    membership: { id: "m1", roleKey: "ADMIN", roleName: "Admin", employeeCode: null },
    permissions: new Set<string>(["employees.view", "employees.manage"]),
    source: "supabase",
  };
  return {
    db,
    session,
    signedIn: true,
    scope: "all" as "all" | Set<string>,
    authOptions: [] as unknown[],
    raise: vi.fn(),
    decide: vi.fn(),
    list: vi.fn(),
    smsRequest: vi.fn(),
    smsComplete: vi.fn(),
    adminLink: vi.fn(),
    resetRefusal: vi.fn(),
  };
});

vi.mock("@/lib/auth/api-auth", () => ({
  isUuid: (v?: string | null) =>
    Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)),
  resolveApiAuth: vi.fn(async (_req: unknown, options?: unknown) => {
    h.authOptions.push(options);
    if (!h.signedIn) return { ok: false, status: 401, code: "UNAUTHORIZED", error: "Authentication required." };
    return {
      ok: true,
      db: h.db,
      user: { id: h.session.user.id, isPlatformAdmin: false },
      tenantId: h.session.tenant.id,
      membership: { id: h.session.membership.id },
      session: h.session,
    };
  }),
  apiAuthError: vi.fn(
    (f: { status: number; code: string; error: string }) =>
      new Response(JSON.stringify({ ok: false, code: f.code, error: f.error }), { status: f.status }),
  ),
}));
vi.mock("@/lib/security/rate-limiter", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  rateLimitResponse: vi.fn(() => new Response(JSON.stringify({ ok: false }), { status: 429 })),
}));
vi.mock("@/lib/users/mobile-change/service", () => ({
  raiseMobileChange: h.raise,
  decideMobileChange: h.decide,
  MOBILE_CHANGE_GONE: "That request is no longer available.",
  MOBILE_CHANGE_CANT_DECIDE: "You can't decide this request.",
  MOBILE_CHANGE_COMPANY_DECIDES: "This request is waiting for the company to decide.",
}));
vi.mock("@/lib/users/mobile-change/pending", () => ({ listDecidableMobileChanges: h.list }));
vi.mock("@/lib/auth/password-reset", () => ({
  requestSmsResetAction: h.smsRequest,
  completeSmsResetAction: h.smsComplete,
  createAdminResetLink: h.adminLink,
  resetPasswordRefusal: h.resetRefusal,
}));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: vi.fn(async () => h.scope) }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdmin: vi.fn(() => null), ADMIN_KEY_MISSING: "x" }));
vi.mock("@/lib/invites/deliver", () => ({ deliverInvite: vi.fn() }));

import { GET as listChanges, POST as raiseChange } from "@/app/api/v1/mobile-changes/route";
import { POST as decideChange } from "@/app/api/v1/mobile-changes/[requestId]/decide/route";
import { POST as forgotPassword } from "@/app/api/v1/auth/forgot-password/route";
import { POST as resetWithCode } from "@/app/api/v1/auth/reset-with-code/route";
import { POST as resetPassword } from "@/app/api/v1/employees/[membershipId]/reset-password/route";
import { GET as employeesGET } from "@/app/api/v1/employees/route";

function post(url: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

beforeEach(() => {
  vi.clearAllMocks();
  h.signedIn = true;
  h.scope = "all";
  h.authOptions = [];
  h.session.membership.roleKey = "ADMIN";
  h.session.permissions = new Set(["employees.view", "employees.manage"]);
  h.db.attendanceRecord.findMany.mockResolvedValue([]);
  h.db.tenantMembership.findMany.mockResolvedValue([]);
});

/* ------------------------------------------------------------------ list */

describe("GET /api/v1/mobile-changes", () => {
  it("refuses a signed-out call before listing", async () => {
    h.signedIn = false;
    const res = await listChanges(new NextRequest("http://localhost/api/v1/mobile-changes"));
    expect(res.status).toBe(401);
    expect(h.list).not.toHaveBeenCalled();
  });

  it("needs the approval permission in the Employees module", async () => {
    h.list.mockResolvedValue([]);
    await listChanges(new NextRequest("http://localhost/api/v1/mobile-changes"));
    expect(h.authOptions[0]).toEqual({ module: "EMPLOYEES", requiredPermission: "employees.mobile_change.approve" });
  });

  it("lists what the session may decide, masked old → new and masked reason", async () => {
    h.list.mockResolvedValue([
      {
        requestId: REQ_ID,
        tenantId: "t1",
        displayName: "Asha Rao",
        oldPhone: "+91 XXXXXXXX23",
        newPhone: "+91 XXXXXXXX10",
        reason: "Lost my phone, new one is +91 XXXXXXXX10",
        requestedByName: "Asha Rao",
        createdAt: new Date("2026-12-05T05:00:00.000Z"),
      },
    ]);
    const res = await listChanges(new NextRequest("http://localhost/api/v1/mobile-changes"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(h.list).toHaveBeenCalledWith(h.session);
    expect(body.ok).toBe(true);
    expect(body.data[0]).toMatchObject({
      requestId: REQ_ID,
      displayName: "Asha Rao",
      oldPhone: "+91 XXXXXXXX23",
      newPhone: "+91 XXXXXXXX10",
      createdAt: "2026-12-05T05:00:00.000Z",
    });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("masks any full number left in a reason before it leaves", async () => {
    h.list.mockResolvedValue([
      {
        requestId: REQ_ID,
        tenantId: "t1",
        displayName: "Asha Rao",
        oldPhone: "+91 XXXXXXXX23",
        newPhone: "+91 XXXXXXXX10",
        reason: `Call me on ${FULL}`,
        requestedByName: "Asha Rao",
        createdAt: new Date(),
      },
    ]);
    const body = await (await listChanges(new NextRequest("http://localhost/api/v1/mobile-changes"))).json();
    expect(JSON.stringify(body)).not.toContain(DIGITS);
    expect(body.data[0].reason).toBe("Call me on +91 XXXXXXXX23");
  });
});

/* ----------------------------------------------------------------- raise */

describe("POST /api/v1/mobile-changes (raise)", () => {
  it("refuses a signed-out call", async () => {
    h.signedIn = false;
    const res = await raiseChange(post("/api/v1/mobile-changes", { targetUserId: TARGET_USER, newPhone: FULL, reason: "New SIM card" }));
    expect(res.status).toBe(401);
    expect(h.raise).not.toHaveBeenCalled();
  });

  it("any signed-in person may ask (no module or permission gate on the route)", async () => {
    h.raise.mockResolvedValue({ ok: true, requestId: REQ_ID });
    await raiseChange(post("/api/v1/mobile-changes", { targetUserId: TARGET_USER, newPhone: FULL, reason: "New SIM card" }));
    expect(h.authOptions[0]).toBeUndefined();
  });

  it("hands the session and the input to raiseMobileChange; the reply has no number", async () => {
    h.raise.mockResolvedValue({ ok: true, requestId: REQ_ID });
    const res = await raiseChange(post("/api/v1/mobile-changes", { targetUserId: TARGET_USER, newPhone: FULL, reason: "New SIM card" }));
    expect(res.status).toBe(200);
    expect(h.raise).toHaveBeenCalledWith(h.session, { targetUserId: TARGET_USER, newPhone: FULL, reason: "New SIM card" });
    const text = await res.text();
    expect(text).not.toContain(DIGITS);
    expect(JSON.parse(text)).toEqual({ ok: true, requestId: REQ_ID, message: expect.any(String) });
  });

  it("an unreadable body is refused without calling the service", async () => {
    const res = await raiseChange(post("/api/v1/mobile-changes", { targetUserId: "not-a-uuid", newPhone: FULL, reason: "x" }));
    expect(res.status).toBe(400);
    expect(h.raise).not.toHaveBeenCalled();
  });

  it("passes on the service's refusal: not allowed is 403", async () => {
    h.raise.mockResolvedValue({ ok: false, error: "You can't request a change for this person." });
    const res = await raiseChange(post("/api/v1/mobile-changes", { targetUserId: TARGET_USER, newPhone: FULL, reason: "New SIM card" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("You can't request a change for this person.");
  });

  it("a taken or open request is 409, and the error names no number", async () => {
    h.raise.mockResolvedValue({ ok: false, error: "This number is already in use." });
    const res = await raiseChange(post("/api/v1/mobile-changes", { targetUserId: TARGET_USER, newPhone: FULL, reason: "New SIM card" }));
    expect(res.status).toBe(409);
    expect(await res.text()).not.toContain(DIGITS);
  });

  it("too many requests from one person is a 429 in the service's words", async () => {
    h.raise.mockResolvedValue({ ok: false, error: "Too many number change requests. Try again in an hour." });
    const res = await raiseChange(post("/api/v1/mobile-changes", { targetUserId: TARGET_USER, newPhone: FULL, reason: "New SIM card" }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ ok: false, error: "Too many number change requests. Try again in an hour." });
  });
});

/* ---------------------------------------------------------------- decide */

describe("POST /api/v1/mobile-changes/[requestId]/decide", () => {
  const url = `/api/v1/mobile-changes/${REQ_ID}/decide`;

  it("refuses a signed-out call", async () => {
    h.signedIn = false;
    const res = await decideChange(post(url, { decision: "APPROVED" }), params({ requestId: REQ_ID }));
    expect(res.status).toBe(401);
    expect(h.decide).not.toHaveBeenCalled();
  });

  it("needs the approval permission in the Employees module", async () => {
    h.decide.mockResolvedValue({ ok: true, final: false });
    await decideChange(post(url, { decision: "APPROVED" }), params({ requestId: REQ_ID }));
    expect(h.authOptions[0]).toEqual({ module: "EMPLOYEES", requiredPermission: "employees.mobile_change.approve" });
  });

  it("decides the session's own company's vote, as that company (never as Flowacord)", async () => {
    h.decide.mockResolvedValue({ ok: true, final: true });
    const res = await decideChange(
      post(url, { decision: "REJECTED", note: "Please ask in person", tenantId: "someone-elses" }),
      params({ requestId: REQ_ID }),
    );
    expect(res.status).toBe(200);
    expect(h.decide).toHaveBeenCalledWith(
      { session: h.session, platformAdmin: null },
      { requestId: REQ_ID, tenantId: "t1", decision: "REJECTED", note: "Please ask in person" },
    );
    expect((await res.json()).ok).toBe(true);
  });

  it("a bad id or decision is refused without calling the service", async () => {
    const bad = await decideChange(post("/x", { decision: "APPROVED" }), params({ requestId: "nope" }));
    expect(bad.status).toBe(400);
    const badDecision = await decideChange(post(url, { decision: "MAYBE" }), params({ requestId: REQ_ID }));
    expect(badDecision.status).toBe(400);
    expect(h.decide).not.toHaveBeenCalled();
  });

  it("passes on a refusal in the service's words", async () => {
    h.decide.mockResolvedValue({ ok: false, error: "You can't decide this request." });
    const res = await decideChange(post(url, { decision: "APPROVED" }), params({ requestId: REQ_ID }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("You can't decide this request.");
  });

  it("a missing note on a rejection is a 400 with the service's words", async () => {
    h.decide.mockResolvedValue({ ok: false, error: "Write a short note so they know why it was rejected." });
    const res = await decideChange(post(url, { decision: "REJECTED" }), params({ requestId: REQ_ID }));
    expect(res.status).toBe(400);
  });
});

/* ------------------------------------------------------- forgot password */

describe("POST /api/v1/auth/forgot-password", () => {
  it("a mobile number goes to the SMS action; the reply is only what comes next", async () => {
    h.smsRequest.mockResolvedValue({ ok: true, next: "ask-admin" });
    const res = await forgotPassword(post("/api/v1/auth/forgot-password", { identifier: "98290 11223" }));
    expect(res.status).toBe(200);
    expect(h.smsRequest).toHaveBeenCalledWith("98290 11223");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: true, next: "ask-admin" });
    expect(text).not.toContain(DIGITS);
  });

  it("the same reply whether or not the number belongs to anyone (the action answers alike)", async () => {
    h.smsRequest.mockResolvedValue({ ok: true, next: "code" });
    const known = await (await forgotPassword(post("/api/v1/auth/forgot-password", { identifier: FULL }))).json();
    const unknown = await (await forgotPassword(post("/api/v1/auth/forgot-password", { identifier: "+919999999999" }))).json();
    expect(known).toEqual(unknown);
  });

  it("an email is answered 'email' (the app asks Supabase for the link) without the SMS action", async () => {
    const res = await forgotPassword(post("/api/v1/auth/forgot-password", { identifier: "Me@Example.com" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, next: "email" });
    expect(h.smsRequest).not.toHaveBeenCalled();
  });

  it("neither an email nor a mobile: 400, nothing echoed", async () => {
    const res = await forgotPassword(post("/api/v1/auth/forgot-password", { identifier: "12345" }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain("12345");
    expect(h.smsRequest).not.toHaveBeenCalled();
  });

  it("needs no session", async () => {
    h.signedIn = false;
    h.smsRequest.mockResolvedValue({ ok: true, next: "code" });
    const res = await forgotPassword(post("/api/v1/auth/forgot-password", { identifier: FULL }));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/v1/auth/reset-with-code", () => {
  it("hands the identifier, code and password to the SMS action", async () => {
    h.smsComplete.mockResolvedValue({ ok: true });
    const res = await resetWithCode(
      post("/api/v1/auth/reset-with-code", { identifier: FULL, code: "123456", password: "New-pass-2026" }),
    );
    expect(res.status).toBe(200);
    expect(h.smsComplete).toHaveBeenCalledWith({ identifier: FULL, code: "123456", password: "New-pass-2026" });
    const text = await res.text();
    expect(JSON.parse(text).ok).toBe(true);
    expect(text).not.toContain(DIGITS);
  });

  it("a wrong code comes back as the action's generic words, 400", async () => {
    h.smsComplete.mockResolvedValue({ ok: false, error: "Wrong or expired code." });
    const res = await resetWithCode(
      post("/api/v1/auth/reset-with-code", { identifier: FULL, code: "000000", password: "New-pass-2026" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "Wrong or expired code." });
  });

  it("missing fields: 400 without calling the action", async () => {
    const res = await resetWithCode(post("/api/v1/auth/reset-with-code", { identifier: FULL }));
    expect(res.status).toBe(400);
    expect(h.smsComplete).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------- admin's reset link */

describe("POST /api/v1/employees/[membershipId]/reset-password", () => {
  const url = `/api/v1/employees/${MEMBER_ID}/reset-password`;

  it("refuses a signed-out call", async () => {
    h.signedIn = false;
    const res = await resetPassword(post(url, {}), params({ membershipId: MEMBER_ID }));
    expect(res.status).toBe(401);
    expect(h.adminLink).not.toHaveBeenCalled();
  });

  it("needs employees.manage in the Employees module", async () => {
    h.adminLink.mockResolvedValue({ ok: false, error: "x" });
    await resetPassword(post(url, {}), params({ membershipId: MEMBER_ID }));
    expect(h.authOptions[0]).toEqual({ module: "EMPLOYEES", requiredPermission: "employees.manage" });
  });

  it("hands the session and the membership to the shared gate + link maker", async () => {
    h.adminLink.mockResolvedValue({ ok: true, whatsappUrl: `https://wa.me/91${DIGITS}?text=hi`, emailed: true });
    const res = await resetPassword(post(url, {}), params({ membershipId: MEMBER_ID }));
    expect(res.status).toBe(200);
    expect(h.adminLink).toHaveBeenCalledWith(h.session, MEMBER_ID);
    const body = await res.json();
    expect(body).toEqual({ ok: true, whatsappUrl: `https://wa.me/91${DIGITS}?text=hi`, emailed: true });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("a refusal is 403 in the gate's words, with no link", async () => {
    h.adminLink.mockResolvedValue({ ok: false, error: "You can't send a password reset link for this person." });
    const res = await resetPassword(post(url, {}), params({ membershipId: MEMBER_ID }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body).toEqual({ ok: false, error: "You can't send a password reset link for this person." });
  });

  it("a bad id is refused without calling the action", async () => {
    const res = await resetPassword(post("/x", {}), params({ membershipId: "nope" }));
    expect(res.status).toBe(400);
    expect(h.adminLink).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------- employees list */

const member = (id: string, userId: string, phone: string | null, roleKey = "EMPLOYEE") => ({
  id,
  userId,
  status: "ACTIVE",
  employeeCode: id.toUpperCase(),
  canCheckInAtAnyBranch: false,
  designation: null,
  branch: null,
  role: { name: roleKey, key: roleKey },
  department: null,
  designationRef: null,
  user: {
    id: userId,
    displayName: "Asha Rao",
    email: "asha@example.com",
    phone,
    authUserId: `auth-${userId}`,
    status: "ACTIVE",
    isPlatformAdmin: false,
  },
});

describe("GET /api/v1/employees — flags and search", () => {
  it("each person carries userId and the server's canShowMobile, never a full number", async () => {
    h.db.tenantMembership.findMany.mockResolvedValueOnce([member("m2", "u2", FULL), member("m3", "u3", null)]);
    h.resetRefusal.mockResolvedValue(null);
    const body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data[0]).toMatchObject({ id: "m2", userId: "u2", phone: "+91 XXXXXXXX23", canShowMobile: true });
    // No number, nothing to show.
    expect(body.data[1]).toMatchObject({ userId: "u3", phone: "Not set", canShowMobile: false });
    expect(JSON.stringify(body)).not.toContain(DIGITS);
  });

  it("a Manager sees Show only for people in their reporting line", async () => {
    h.session.membership.roleKey = "MANAGER";
    h.session.permissions = new Set(["employees.view"]);
    h.scope = new Set(["m2"]);
    h.db.tenantMembership.findMany.mockResolvedValueOnce([member("m2", "u2", FULL), member("m3", "u3", "+919876543210")]);
    const body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data.find((e: { id: string }) => e.id === "m2").canShowMobile).toBe(true);
    expect(body.data.find((e: { id: string }) => e.id === "m3").canShowMobile).toBe(false);
  });

  it("an Employee never gets Show, Reset password or Request number change for someone else", async () => {
    h.session.membership.roleKey = "EMPLOYEE";
    h.session.permissions = new Set([]);
    h.db.tenantMembership.findMany.mockResolvedValueOnce([member("m2", "u2", FULL)]);
    h.resetRefusal.mockResolvedValue("You can't send a password reset link for this person.");
    const body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data[0]).toMatchObject({ canShowMobile: false, canResetPassword: false, canRequestMobileChange: false });
  });

  it("canResetPassword is the shared gate's answer, with everyone's roles loaded in one query", async () => {
    h.db.tenantMembership.findMany
      .mockResolvedValueOnce([member("m2", "u2", FULL), member("m3", "u3", "+919876543210")])
      .mockResolvedValueOnce([
        { userId: "u2", role: { key: "EMPLOYEE" } },
        { userId: "u3", role: { key: "OWNER" } },
      ]);
    h.resetRefusal.mockImplementation(async (_s: unknown, m: { id: string }) => (m.id === "m2" ? null : "No."));
    const body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data[0].canResetPassword).toBe(true);
    expect(body.data[1].canResetPassword).toBe(false);
    // The cross-company roles were handed to the gate rather than queried per person.
    expect(h.resetRefusal).toHaveBeenCalledWith(h.session, expect.objectContaining({ id: "m3" }), "all", {
      rank: expect.any(Function),
      allRoleRanks: [5],
    });
    expect(h.db.tenantMembership.findMany).toHaveBeenCalledTimes(2);
  });

  it("an Admin may raise a number change for an Employee, not for an Owner", async () => {
    h.db.tenantMembership.findMany.mockResolvedValueOnce([
      member("m2", "u2", FULL),
      member("m3", "u3", "+919876543210", "OWNER"),
    ]);
    h.resetRefusal.mockResolvedValue("No.");
    const body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data[0].canRequestMobileChange).toBe(true);
    expect(body.data[1].canRequestMobileChange).toBe(false);
  });

  it("searches on the server: name, number, email and code, with the query from ?q", async () => {
    await employeesGET(new NextRequest("http://localhost/api/v1/employees?q=98290%2011"));
    const where = h.db.tenantMembership.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { user: { displayName: { contains: "98290 11", mode: "insensitive" } } },
        { user: { phone: { contains: "9829011" } } },
        { user: { email: { contains: "98290 11", mode: "insensitive" } } },
        { employeeCode: { contains: "98290 11", mode: "insensitive" } },
      ]),
    );
  });

  it("a Viewer's digits search name, email and code only, never the number", async () => {
    h.session.membership.roleKey = "VIEWER";
    h.session.permissions = new Set(["employees.view"]);
    h.scope = new Set(["m2"]);
    await employeesGET(new NextRequest("http://localhost/api/v1/employees?q=9829011"));
    const where = h.db.tenantMembership.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where.OR)).not.toContain("phone");
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { user: { displayName: { contains: "9829011", mode: "insensitive" } } },
        { employeeCode: { contains: "9829011", mode: "insensitive" } },
      ]),
    );
  });

  it("a support session never searches the number, even as Owner", async () => {
    h.session.membership.roleKey = "OWNER";
    (h.session as { source: string }).source = "support";
    try {
      await employeesGET(new NextRequest("http://localhost/api/v1/employees?q=9829011"));
      const where = h.db.tenantMembership.findMany.mock.calls[0][0].where;
      expect(JSON.stringify(where.OR)).not.toContain("phone");
    } finally {
      (h.session as { source: string }).source = "supabase";
    }
  });

  it("a one-letter query does not filter", async () => {
    await employeesGET(new NextRequest("http://localhost/api/v1/employees?q=a"));
    const where = h.db.tenantMembership.findMany.mock.calls[0][0].where;
    expect(where.OR).toBeUndefined();
  });
});
