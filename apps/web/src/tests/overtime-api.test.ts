/**
 * /api/v1/overtime — the phone's overtime list, month summary and decision.
 * Sign-in and the service are stood in; the route's own job is proven here:
 * reading the month, refusing bad input, passing the decision through.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  session: { tenant: { id: "t1", timezone: "Asia/Kolkata" }, membership: { id: "m1", roleKey: "EMPLOYEE" } },
  listOvertime: vi.fn(),
  overtimeMonthSummary: vi.fn(),
  decideOvertime: vi.fn(),
  settle: vi.fn(async () => {}),
}));

vi.mock("@/lib/overtime/settle", () => ({ settleOvertimeQuietly: h.settle }));

vi.mock("@/lib/auth/api-auth", () => ({
  resolveApiAuth: vi.fn(async () => ({ ok: true, session: h.session })),
  apiAuthError: vi.fn(() => new Response(JSON.stringify({ ok: false }), { status: 401 })),
}));

vi.mock("@/lib/overtime/service", () => ({
  monthRange: (month: string) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? { gte: new Date(), lt: new Date() } : null),
  listOvertime: h.listOvertime,
  overtimeMonthSummary: h.overtimeMonthSummary,
  decideOvertime: h.decideOvertime,
}));

import { GET, PATCH } from "@/app/api/v1/overtime/route";

const get = (qs: string) => GET(new NextRequest(`http://localhost/api/v1/overtime${qs}`));
const patch = (body: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/v1/overtime", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.listOvertime.mockResolvedValue([]);
  h.overtimeMonthSummary.mockResolvedValue({ rows: [], totalAmount: 0 });
  h.decideOvertime.mockResolvedValue({ ok: true, message: "Done." });
});

describe("GET /api/v1/overtime", () => {
  it("settles the company's open visits before the team and summary views, not for mine (I4)", async () => {
    await get("?view=team&month=2026-12");
    await get("?view=summary&month=2026-12");
    expect(h.settle).toHaveBeenCalledTimes(2);
    expect(h.settle).toHaveBeenCalledWith("t1", "Asia/Kolkata");
    h.settle.mockClear();
    await get("?view=mine&month=2026-12");
    expect(h.settle).not.toHaveBeenCalled();
  });

  it("refuses a bad month with 400", async () => {
    for (const month of ["2026-13", "nope", "2026-1"]) {
      const res = await get(`?view=mine&month=${month}`);
      expect(res.status).toBe(400);
      expect((await res.json()).ok).toBe(false);
    }
    expect(h.listOvertime).not.toHaveBeenCalled();
  });

  it("refuses an explicit empty month with 400", async () => {
    expect((await get("?view=mine&month=")).status).toBe(400);
  });

  it("refuses an unknown view with 400", async () => {
    expect((await get("?view=all&month=2026-12")).status).toBe(400);
  });

  it("lists mine and team for the month", async () => {
    h.listOvertime.mockResolvedValue([{ id: "o1" }]);
    const res = await get("?view=team&month=2026-12");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: [{ id: "o1" }], companyWide: false });
    expect(h.listOvertime).toHaveBeenCalledWith(h.session, { view: "team", month: "2026-12" });
  });

  it("defaults the month to the current one in the company's timezone", async () => {
    await get("");
    const call = h.listOvertime.mock.calls[0][1];
    expect(call.view).toBe("mine");
    expect(call.month).toMatch(/^\d{4}-\d{2}$/);
  });

  it("gives a non-admin an empty summary", async () => {
    const res = await get("?view=summary&month=2026-12");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: { rows: [], totalAmount: 0 }, companyWide: false });
    expect(h.overtimeMonthSummary).toHaveBeenCalledWith(h.session, "2026-12");
  });

  it.each([
    ["OWNER", true],
    ["SUPER_ADMIN", true],
    ["ADMIN", true],
    ["HR", true],
    ["MANAGER", false],
    ["EMPLOYEE", false],
  ])("tells the phone whether a %s sees the whole company", async (roleKey, wide) => {
    const before = h.session.membership.roleKey;
    h.session.membership.roleKey = roleKey;
    try {
      for (const view of ["mine", "team", "summary"]) {
        const body = await (await get(`?view=${view}&month=2026-12`)).json();
        expect(body.companyWide).toBe(wide);
      }
    } finally {
      h.session.membership.roleKey = before;
    }
  });
});

describe("PATCH /api/v1/overtime", () => {
  it("passes a decision through", async () => {
    const res = await patch({ requestId: "r1", decision: "APPROVED", minutes: 45, reason: "ok" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, message: "Done." });
    expect(h.decideOvertime).toHaveBeenCalledWith(h.session, {
      requestId: "r1",
      decision: "APPROVED",
      minutes: 45,
      reason: "ok",
    });
  });

  it("refuses bad input with 400", async () => {
    for (const body of [
      {},
      { requestId: "", decision: "APPROVED" },
      { requestId: "r1", decision: "MAYBE" },
      { requestId: "r1", decision: "APPROVED", minutes: -1 },
      { requestId: "r1", decision: "APPROVED", minutes: 1.5 },
      { requestId: "r1", decision: "REJECTED", reason: 5 },
    ]) {
      const res = await patch(body);
      expect(res.status).toBe(400);
    }
    expect(h.decideOvertime).not.toHaveBeenCalled();
  });

  it.each([
    ["INVALID", 400],
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
    ["CONFLICT", 409],
  ])("maps a %s refusal to %i with the service's words", async (code, status) => {
    h.decideOvertime.mockResolvedValue({ ok: false, error: "Some words.", code });
    const res = await patch({ requestId: "r1", decision: "REJECTED", reason: "x" });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ ok: false, error: "Some words." });
  });
});
