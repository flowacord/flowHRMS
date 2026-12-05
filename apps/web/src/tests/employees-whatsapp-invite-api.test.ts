/**
 * The phone app's WhatsApp invitation (Task 3, open items 2026-12-05).
 *
 * - POST /api/v1/employees with no email: the website's "no email" path. The
 *   person is added with their mobile as their sign-in, a link invitation is
 *   made (nothing emailed) and the wa.me address comes back, but only for a
 *   viewer who may see the number (the Show button's rule).
 * - POST /api/v1/employees/[membershipId]/invite-whatsapp: send it again for
 *   a person still INVITED with no email.
 * - An invitation with an email is unchanged.
 *
 * No test here carries a real person: made-up names and numbers only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const DIGITS = "9829011223";
const FULL = `+91${DIGITS}`;
const MEMBER_ID = "22222222-2222-4222-8222-222222222222";
const LINK = "https://hrms.example.com/invite/tok123";

const h = vi.hoisted(() => {
  const tx = {
    user: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "new-user", ...data })),
      update: vi.fn(async () => ({})),
    },
    tenantMembership: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "new-member-1234",
        employeeCode: null,
        designation: data.designation ?? null,
        userId: "new-user",
        user: { id: "new-user", displayName: "Asha Verma", phone: "+919829011223", email: null },
        role: { name: "Employee" },
        department: null,
      })),
    },
  };
  const db = {
    role: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => ({ id: "r-emp", key: "EMPLOYEE", name: "Employee" })),
    },
    designation: { findFirst: vi.fn(async () => null) },
    department: { findFirst: vi.fn(async () => null) },
    user: { findFirst: vi.fn(async (): Promise<unknown> => null) },
    attendanceRecord: { findMany: vi.fn(async () => []) },
    tenant: { findUnique: vi.fn(async () => ({ selfSignup: false, ownerEmailVerifiedAt: null })) },
    tenantMembership: { findFirst: vi.fn(), findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const session = {
    tenant: { id: "t1", name: "Test Traders", timezone: "Asia/Kolkata" },
    user: { id: "u1", displayName: "Me Admin", email: "me@example.com", isPlatformAdmin: false },
    membership: { id: "m1", roleKey: "ADMIN", roleName: "Admin", employeeCode: null },
    permissions: new Set<string>(["employees.view", "employees.manage"]),
    source: "supabase",
  };
  return {
    db,
    tx,
    session,
    signedIn: true,
    scope: "all" as "all" | Set<string>,
    authOptions: [] as unknown[],
    createUser: vi.fn(),
    deleteUser: vi.fn(async () => ({})),
    deliver: vi.fn(),
    issueLink: vi.fn(),
    audit: vi.fn(async () => undefined),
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
vi.mock("@/lib/auth/password-reset", () => ({ resetPasswordRefusal: vi.fn(async () => null) }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: h.audit }));
vi.mock("@/lib/authz/record-scope", () => ({ loadRecordScope: vi.fn(async () => h.scope) }));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: vi.fn(() => ({ auth: { admin: { createUser: h.createUser, deleteUser: h.deleteUser } } })),
  ADMIN_KEY_MISSING: "x",
}));
vi.mock("@/lib/invites/deliver", () => ({ deliverInvite: h.deliver, issueLinkInvite: h.issueLink }));

import { GET as employeesGET, POST as addEmployee } from "@/app/api/v1/employees/route";
import { POST as inviteWhatsApp } from "@/app/api/v1/employees/[membershipId]/invite-whatsapp/route";

function post(url: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = (membershipId: string) => ({ params: Promise.resolve({ membershipId }) });

beforeEach(() => {
  vi.clearAllMocks();
  h.signedIn = true;
  h.scope = "all";
  h.authOptions = [];
  h.session.membership.roleKey = "ADMIN";
  h.session.permissions = new Set(["employees.view", "employees.manage"]);
  h.db.user.findFirst.mockResolvedValue(null);
  h.db.role.findMany.mockResolvedValue([]);
  h.createUser.mockResolvedValue({ data: { user: { id: "auth-1" } }, error: null });
  h.issueLink.mockResolvedValue({ link: LINK, inviteId: "inv-1" });
  h.deliver.mockResolvedValue({ sent: true, link: LINK });
});

const noEmail = { name: "Asha Verma", mobile: DIGITS };

describe("POST /api/v1/employees — no email (WhatsApp invitation)", () => {
  it("adds them by mobile, makes a link invitation, emails nothing and returns the WhatsApp address", async () => {
    const res = await addEmployee(post("/api/v1/employees", noEmail));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.issueLink).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t1", invitedByUserId: "u1" }),
      { membershipId: "new-member-1234", isResend: false },
    );
    expect(body.whatsappUrl).toMatch(new RegExp(`^https://wa\\.me/91${DIGITS}\\?text=`));
    expect(decodeURIComponent(body.whatsappUrl)).toContain(LINK);
    expect(body.inviteLink).toBe(LINK);
    // The user row has no email; the sign-in account uses the hidden address.
    expect(h.tx.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: null, phone: FULL, status: "INVITED" }),
    });
    expect(h.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ email: expect.stringMatching(/@no-email\.flowhrms\.invalid$/), email_confirm: true }),
    );
    // The employee in the response is masked, never the full number.
    expect(body.employee.phone).not.toContain(DIGITS);
    expect(body.employee.email).toBe("");
  });

  it("audits the invitation as a LINK one and the WhatsApp address, never with the number or link", async () => {
    await addEmployee(post("/api/v1/employees", noEmail));
    const calls = h.audit.mock.calls as unknown as [unknown, { action: string; metadata?: Record<string, unknown> }][];
    const invited = calls.find((c) => c[1].action === "employee.invited")!;
    expect(invited[1].metadata).toMatchObject({ channel: "LINK", via: "mobile" });
    expect(calls.some((c) => c[1].action === "employee.invite_whatsapp_sent")).toBe(true);
    const all = JSON.stringify(calls.map((c) => c[1]));
    expect(all).not.toContain(DIGITS);
    expect(all).not.toContain(LINK);
  });

  it("gives the link but no WhatsApp address to someone who may not see numbers", async () => {
    h.session.membership.roleKey = "EMPLOYEE";
    const res = await addEmployee(post("/api/v1/employees", noEmail));
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.whatsappUrl).toBeUndefined();
    expect(body.inviteLink).toBe(LINK);
  });

  it("refuses a viewer without employees.manage before anything is made", async () => {
    // The route asks the shared auth for the permission; a refusal stops there.
    await addEmployee(post("/api/v1/employees", noEmail));
    expect(h.authOptions[0]).toEqual({ module: "EMPLOYEES", requiredPermission: "employees.manage" });
    h.signedIn = false;
    const res = await addEmployee(post("/api/v1/employees", noEmail));
    expect(res.status).toBe(401);
    expect(h.tx.user.create).toHaveBeenCalledTimes(1);
  });

  it("still refuses a role above the viewer's own", async () => {
    h.db.role.findFirst.mockResolvedValueOnce({ id: "r-own", key: "OWNER", name: "Owner" });
    const res = await addEmployee(post("/api/v1/employees", { ...noEmail, role: "owner" }));
    expect(res.status).toBe(403);
    expect(h.tx.user.create).not.toHaveBeenCalled();
    expect(h.issueLink).not.toHaveBeenCalled();
  });

  it("refuses a number already in use without saying whose", async () => {
    h.db.user.findFirst.mockResolvedValueOnce({ id: "x", displayName: "Someone", memberships: [] });
    const res = await addEmployee(post("/api/v1/employees", noEmail));
    expect(res.status).toBe(409);
    expect(h.tx.user.create).not.toHaveBeenCalled();
  });

  it("removes the hidden sign-in account when the records fail to save", async () => {
    h.tx.tenantMembership.create.mockRejectedValueOnce(new Error("db down"));
    const res = await addEmployee(post("/api/v1/employees", noEmail));
    expect(res.status).toBe(500);
    expect(h.deleteUser).toHaveBeenCalledWith("auth-1");
  });

  it("if the link can't be made, they are still added and told to press Send from the app", async () => {
    h.issueLink.mockRejectedValueOnce(new Error("boom"));
    const body = await (await addEmployee(post("/api/v1/employees", noEmail))).json();
    expect(body.ok).toBe(true);
    expect(body.whatsappUrl).toBeUndefined();
    expect(body.message).toMatch(/Send invitation/i);
  });
});

describe("POST /api/v1/employees — with an email (unchanged)", () => {
  it("emails the invitation, creates the account on that address and returns no WhatsApp address", async () => {
    const res = await addEmployee(post("/api/v1/employees", { ...noEmail, email: "asha@example.com" }));
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.issueLink).not.toHaveBeenCalled();
    expect(h.createUser).toHaveBeenCalledWith(expect.objectContaining({ email: "asha@example.com" }));
    expect(body.whatsappUrl).toBeUndefined();
    expect(body.message).toContain("asha@example.com");
  });
});

describe("POST /api/v1/employees/[membershipId]/invite-whatsapp", () => {
  const url = `/api/v1/employees/${MEMBER_ID}/invite-whatsapp`;
  const invited = {
    id: MEMBER_ID,
    userId: "33333333-3333-4333-8333-333333333333",
    status: "INVITED",
    role: { key: "EMPLOYEE" },
    user: { displayName: "Asha Verma", phone: FULL, email: null },
    invites: [] as unknown[],
  };

  beforeEach(() => {
    h.db.tenantMembership.findFirst.mockResolvedValue(invited);
  });

  it("refuses a signed-out call", async () => {
    h.signedIn = false;
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(401);
    expect(h.issueLink).not.toHaveBeenCalled();
  });

  it("needs employees.manage in the Employees module", async () => {
    await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(h.authOptions[0]).toEqual({ module: "EMPLOYEES", requiredPermission: "employees.manage" });
  });

  it("makes a fresh link and returns the WhatsApp address, audited without the number", async () => {
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.whatsappUrl).toMatch(new RegExp(`^https://wa\\.me/91${DIGITS}\\?text=`));
    expect(h.issueLink).toHaveBeenCalledWith(expect.anything(), { membershipId: MEMBER_ID, isResend: false });
    const calls = h.audit.mock.calls as unknown as [unknown, { action: string }][];
    expect(calls.map((c) => c[1].action)).toContain("employee.invite_whatsapp_sent");
    expect(JSON.stringify(calls.map((c) => c[1]))).not.toContain(DIGITS);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("is refused for a viewer who may not see the number, and nothing is made", async () => {
    h.session.membership.roleKey = "EMPLOYEE";
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("You can't send this invitation on WhatsApp.");
    expect(h.issueLink).not.toHaveBeenCalled();
  });

  it("a manager outside their own reporting line is refused", async () => {
    h.session.membership.roleKey = "MANAGER";
    h.scope = new Set<string>(["someone-else"]);
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(403);
    expect(h.issueLink).not.toHaveBeenCalled();
  });

  it("HR is refused for an invited Admin, and a custom role with permissions the actor lacks", async () => {
    h.session.membership.roleKey = "HR";
    h.db.tenantMembership.findFirst.mockResolvedValue({ ...invited, role: { key: "ADMIN" } });
    let res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("You can't invite someone with more access than you.");
    h.session.membership.roleKey = "ADMIN";
    h.db.role.findMany.mockResolvedValue([{ key: "ACCOUNTS", permissions: [{ permission: { key: "payroll.run" } }] }] as never);
    h.db.tenantMembership.findFirst.mockResolvedValue({ ...invited, role: { key: "ACCOUNTS" } });
    res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(403);
    expect(h.issueLink).not.toHaveBeenCalled();
    h.session.membership.roleKey = "OWNER";
    expect((await inviteWhatsApp(post(url, {}), params(MEMBER_ID))).status).toBe(200);
  });

  it("someone with an email goes by email, not WhatsApp", async () => {
    h.db.tenantMembership.findFirst.mockResolvedValue({ ...invited, user: { ...invited.user, email: "asha@example.com" } });
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(409);
    expect(h.issueLink).not.toHaveBeenCalled();
  });

  it("someone who already joined is refused", async () => {
    h.db.tenantMembership.findFirst.mockResolvedValue({ ...invited, status: "ACTIVE" });
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(409);
    expect(h.issueLink).not.toHaveBeenCalled();
  });

  it("another company's person (not found in this one) is refused", async () => {
    h.db.tenantMembership.findFirst.mockResolvedValue(null);
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(404);
    expect(h.db.tenantMembership.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: MEMBER_ID, tenantId: "t1" } }),
    );
  });

  it("a bad id is refused without a lookup", async () => {
    const res = await inviteWhatsApp(post("/x", {}), params("nope"));
    expect(res.status).toBe(400);
    expect(h.db.tenantMembership.findFirst).not.toHaveBeenCalled();
  });

  it("the resend limit applies as on the website", async () => {
    h.db.tenantMembership.findFirst.mockResolvedValue({
      ...invited,
      invites: [{ status: "PENDING", resendCount: 5, lastResendAt: new Date(Date.now() - 3_600_000) }],
    });
    const res = await inviteWhatsApp(post(url, {}), params(MEMBER_ID));
    expect(res.status).toBe(429);
    expect(h.issueLink).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/employees — canInviteOnWhatsApp flag", () => {
  const row = (over: Record<string, unknown>) => ({
    id: MEMBER_ID,
    userId: "33333333-3333-4333-8333-333333333333",
    tenantId: "t1",
    status: "INVITED",
    employeeCode: null,
    user: { displayName: "Asha Verma", phone: FULL, email: null },
    role: { key: "EMPLOYEE", name: "Employee", permissions: [] },
    department: null,
    designationRef: null,
    branch: null,
    ...over,
  });

  it("is set for an invited person with no email when the viewer may see numbers", async () => {
    h.db.tenantMembership.findMany.mockResolvedValue([row({})] as never);
    const body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data[0].canInviteOnWhatsApp).toBe(true);
  });

  it("is not set when the invited person's role is above the viewer's", async () => {
    h.session.membership.roleKey = "HR";
    h.db.tenantMembership.findMany.mockResolvedValue([row({ role: { key: "ADMIN", name: "Admin", permissions: [] } })] as never);
    const body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data[0].canInviteOnWhatsApp).toBe(false);
  });

  it("is not set for someone who has an email, has joined, or to a viewer who may not see numbers", async () => {
    h.db.tenantMembership.findMany.mockResolvedValue([
      row({ user: { displayName: "A", phone: FULL, email: "a@example.com" } }),
      row({ id: "x2", status: "ACTIVE" }),
    ] as never);
    let body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data.map((e: { canInviteOnWhatsApp: boolean }) => e.canInviteOnWhatsApp)).toEqual([false, false]);

    h.session.membership.roleKey = "EMPLOYEE";
    h.db.tenantMembership.findMany.mockResolvedValue([row({})] as never);
    body = await (await employeesGET(new NextRequest("http://localhost/api/v1/employees"))).json();
    expect(body.data[0].canInviteOnWhatsApp).toBe(false);
  });
});
