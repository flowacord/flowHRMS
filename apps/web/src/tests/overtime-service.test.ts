/**
 * The overtime service (spec 2026-12-05-overtime-design §6.4–§6.7), with the
 * database, notifications, audit and action tiles stubbed (no database is
 * touched):
 *
 * - overtimeApprovers: manager, department head, HR and owners, once each,
 *   never the person themselves.
 * - startOvertime: one OVERTIME punch and a PENDING request, the day
 *   reopened, the tile raised to the named approvers.
 * - finishOvertime: minutes from the route points; an approval given while
 *   it ran gets its minutes, rate and amount at the finish.
 * - decideOvertime: own, outside-the-line, reasonless and over-long
 *   decisions are refused; the first decision wins; the rate is the
 *   person's own over the company's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALREADY_DECIDED } from "@/lib/authz/approvals";
import { overtimeStartedTitle } from "@/lib/overtime/policy";

type Row = Record<string, unknown>;

interface Member {
  id: string;
  userId: string;
  roleKey: string;
  status: "ACTIVE" | "SUSPENDED";
  displayName: string;
  reportingToId: string | null;
  departmentId: string | null;
  canCheckInAtAnyBranch?: boolean;
  branchId?: string | null;
  overtimeRatePerHour?: number | null;
  employeeCode?: string | null;
}

const h = vi.hoisted(() => ({
  members: [] as Member[],
  departments: [] as Array<{ id: string; headId: string | null; isActive: boolean }>,
  branches: [] as Array<{ id: string; name: string; lat: number | null; lng: number | null; radiusM: number | null; isActive: boolean }>,
  requests: [] as Row[],
  points: [] as Row[],
  punchCount: 0,
  policy: {} as Row,
  /** The second of two approvers pressing at once: the conditional write lands nothing. */
  raceLost: false,
  writes: [] as Array<{ op: string; args: Row }>,
  findManyWhere: [] as Row[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(async () => {}),
  recordSystemAuditEvent: vi.fn(async () => {}),
}));
vi.mock("@/lib/notifications", () => ({
  notify: {
    overtimeStarted: vi.fn(async () => {}),
    overtimeDecision: vi.fn(async () => {}),
    overtimeReminder: vi.fn(async () => {}),
  },
}));
vi.mock("@/lib/actions/service", () => ({
  raiseActionRequest: vi.fn(async () => {}),
  resolveActionRequest: vi.fn(async () => {}),
}));
vi.mock("@/lib/policies", () => ({
  getPolicy: vi.fn(async () => h.policy),
  getPolicyVersion: vi.fn(async () => 1),
}));
vi.mock("@/lib/attendance/service", () => ({
  loadAttendancePolicyMeta: vi.fn(async () => ({ radiusM: 100, version: 1 })),
}));
vi.mock("@/lib/authz/entitlements", () => ({
  loadEntitlements: vi.fn(async () => ({
    modules: { ATTENDANCE: true },
    features: { "ATTENDANCE.any_branch_check_in": { enabled: true } },
    userExceptions: {},
  })),
}));

function memberRow(m: Member): Row {
  const department = h.departments.find((d) => d.id === m.departmentId) ?? null;
  const branch = h.branches.find((b) => b.id === m.branchId) ?? null;
  return {
    ...m,
    department,
    branch,
    role: { key: m.roleKey },
    user: { displayName: m.displayName },
  };
}

function requestRow(r: Row): Row {
  const member = h.members.find((m) => m.id === r.membershipId)!;
  return {
    ...r,
    membership: memberRow(member),
    record: { workDate: new Date("2026-12-05T00:00:00.000Z") },
    decidedBy: null,
  };
}

/** Top-level filters the service uses: equality, null, { not: null }. */
function matches(row: Row, where: Row): boolean {
  for (const [key, want] of Object.entries(where)) {
    if (key === "tenantId") continue;
    const have = row[key];
    if (want === null) {
      if (have != null) return false;
    } else if (typeof want === "object" && want && "not" in want && (want as Row).not === null) {
      if (have == null) return false;
    } else if (typeof want !== "object") {
      if (have !== want) return false;
    }
  }
  return true;
}

vi.mock("@/lib/db", () => {
  const db = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    tenantMembership: {
      findFirst: async ({ where }: { where: { id: string } }) => {
        const m = h.members.find((x) => x.id === where.id);
        return m ? memberRow(m) : null;
      },
      findMany: async ({ where }: { where: Row }) => {
        h.findManyWhere.push(where);
        const or = (where.OR ?? []) as Row[];
        const ids = or.flatMap((c) => ((c.id as { in?: string[] })?.in ?? []));
        const roles = or.flatMap(
          (c) => (((c.role as Row)?.key as { in?: string[] })?.in ?? []),
        );
        return h.members
          .filter((m) => m.status === "ACTIVE")
          .filter((m) => ids.includes(m.id) || roles.includes(m.roleKey))
          .map(memberRow);
      },
    },
    branch: {
      findMany: async () => h.branches.filter((b) => b.isActive),
    },
    attendancePunch: {
      count: async () => h.punchCount,
      create: async ({ data }: { data: Row }) => {
        h.writes.push({ op: "attendancePunch.create", args: data });
        return { id: "punch-new", ...data };
      },
    },
    attendanceRecord: {
      updateMany: async (args: Row) => {
        h.writes.push({ op: "attendanceRecord.updateMany", args });
        return { count: 1 };
      },
    },
    overtimeRequest: {
      create: async ({ data }: { data: Row }) => {
        h.writes.push({ op: "overtimeRequest.create", args: data });
        return { id: "ot-new", ...data };
      },
      findFirst: async ({ where }: { where: Row }) => {
        const r = h.requests.find((x) => x.id === where.id);
        return r && matches(r, where) ? requestRow(r) : null;
      },
      findMany: async ({ where }: { where: Row }) => {
        h.findManyWhere.push(where);
        return h.requests.map(requestRow);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        h.writes.push({ op: "overtimeRequest.updateMany", args: { where, data } });
        if (h.raceLost) return { count: 0 };
        const r = h.requests.find((x) => x.id === where.id);
        if (!r || !matches(r, where)) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      },
    },
    routePoint: {
      findMany: async () => h.points,
    },
  };
  return { getDb: () => db };
});

const { raiseActionRequest } = await import("@/lib/actions/service");
const { notify } = await import("@/lib/notifications");
const { recordSystemAuditEvent } = await import("@/lib/audit");
const svc = await import("@/lib/overtime/service");

function session(membershipId: string, roleKey: string, userId = `u-${membershipId}`) {
  const displayName = h.members.find((m) => m.id === membershipId)?.displayName ?? "Someone";
  return {
    user: { id: userId, displayName, email: null, isPlatformAdmin: false },
    tenant: { id: "t1", slug: "t", name: "T", timezone: "Asia/Kolkata", plan: "PAID" },
    membership: { id: membershipId, roleKey, roleName: roleKey, employeeCode: null },
    permissions: new Set(),
    source: "supabase",
  } as unknown as Parameters<typeof svc.decideOvertime>[0];
}

const HOME = { id: "b1", name: "Head office", lat: 26.9, lng: 75.8, radiusM: null, isActive: true };
const at = (hhmm: string) => new Date(`2026-12-05T${hhmm}:00.000+05:30`);
const write = (op: string) => h.writes.filter((w) => w.op === op);

beforeEach(() => {
  vi.clearAllMocks();
  h.departments = [{ id: "d1", headId: "mgr", isActive: true }];
  h.branches = [HOME];
  h.members = [
    { id: "emp", userId: "u-emp", roleKey: "EMPLOYEE", status: "ACTIVE", displayName: "Ravi Kumar", reportingToId: "mgr", departmentId: "d1", branchId: "b1", overtimeRatePerHour: null },
    { id: "mgr", userId: "u-mgr", roleKey: "MANAGER", status: "ACTIVE", displayName: "Meera", reportingToId: null, departmentId: "d1" },
    { id: "hr", userId: "u-hr", roleKey: "HR", status: "ACTIVE", displayName: "Hema", reportingToId: null, departmentId: null },
    { id: "own", userId: "u-own", roleKey: "OWNER", status: "ACTIVE", displayName: "Om", reportingToId: null, departmentId: null },
    { id: "other", userId: "u-other", roleKey: "MANAGER", status: "ACTIVE", displayName: "Otto", reportingToId: null, departmentId: null },
  ];
  h.requests = [];
  h.points = [];
  h.punchCount = 1;
  h.policy = { overtimeEnabled: true, overtimeMinimumMinutes: 30, overtimeRatePerHour: 100, autoCheckOut: true, lastCheckOutMinutes: 1320 };
  h.raceLost = false;
  h.writes = [];
  h.findManyWhere = [];
});

describe("overtimeApprovers", () => {
  it("lists a manager who also heads the department once, and never the person", async () => {
    const list = await svc.overtimeApprovers("t1", "emp");
    const ids = list.map((a) => a.membershipId);
    expect(ids.filter((id) => id === "mgr")).toHaveLength(1);
    expect(ids).not.toContain("emp");
    expect(new Set(ids)).toEqual(new Set(["mgr", "hr", "own"]));
    expect(list.find((a) => a.membershipId === "hr")?.userId).toBe("u-hr");
  });

  it("leaves out an HR person asking about themselves", async () => {
    const ids = (await svc.overtimeApprovers("t1", "hr")).map((a) => a.membershipId);
    expect(ids).not.toContain("hr");
    expect(ids).toContain("own");
  });
});

describe("startOvertime", () => {
  it("writes an OVERTIME punch and a PENDING request, reopens the day and raises the tile", async () => {
    const result = await svc.startOvertime(session("emp", "EMPLOYEE", "u-emp"), {
      recordId: "rec1",
      at: at("20:30"),
      // An online phone punch: the device's fix time is kept, but it was
      // not captured offline.
      clientAt: at("20:29"),
      offline: false,
      coords: { lat: 26.9, lng: 75.8, accuracyM: 12 },
      distanceM: 5,
      branchId: "b1",
      from: at("19:00"),
    });
    expect(result).toEqual({ punchId: "punch-new", requestId: "ot-new" });

    const punch = write("attendancePunch.create")[0].args;
    expect(punch).toMatchObject({ kind: "OVERTIME", sequence: 2, recordId: "rec1", checkInAt: at("20:30"), checkInOutcome: "INSIDE" });
    expect(punch).toMatchObject({ checkInClientAt: at("20:29"), offlineCaptured: false });

    const request = write("overtimeRequest.create")[0].args;
    expect(request).toMatchObject({ status: "PENDING", punchId: "punch-new", fromAt: at("19:00"), punchInAt: at("20:30"), membershipId: "emp" });

    const record = write("attendanceRecord.updateMany")[0].args as { data: Row };
    expect(record.data).toMatchObject({ checkOutAt: null, checkOutClientAt: null, checkOutLat: null, checkOutLng: null, checkOutOutcome: null });

    expect(raiseActionRequest).toHaveBeenCalledTimes(1);
    const raised = vi.mocked(raiseActionRequest).mock.calls[0][0];
    expect(raised).toMatchObject({ kind: "OVERTIME_REQUEST", subjectType: "overtime", subjectId: "ot-new", aboutMembershipId: "emp" });
    expect(new Set(raised.recipients!.map((r) => r.userId))).toEqual(new Set(["u-mgr", "u-hr", "u-own"]));

    expect(notify.overtimeStarted).toHaveBeenCalledTimes(1);
    const [, userIds, name] = vi.mocked(notify.overtimeStarted).mock.calls[0];
    expect(new Set(userIds)).toEqual(new Set(["u-mgr", "u-hr", "u-own"]));
    expect(name).toBe("Ravi Kumar");
  });
});

describe("finishOvertime", () => {
  // Inside every 10 minutes from 19:00 to 19:30, then one point far away.
  function points() {
    h.points = [
      { at: at("19:00"), lat: 26.9, lng: 75.8, accuracyM: 10, isMocked: false },
      { at: at("19:10"), lat: 26.9, lng: 75.8, accuracyM: 10, isMocked: false },
      { at: at("19:20"), lat: 26.9001, lng: 75.8, accuracyM: 10, isMocked: false },
      { at: at("19:30"), lat: 27.5, lng: 75.8, accuracyM: 10, isMocked: false },
    ];
  }

  it("records inside, outside and unknown minutes from the route points", async () => {
    points();
    h.requests = [{ id: "ot1", tenantId: "t1", membershipId: "emp", fromAt: at("19:00"), punchInAt: at("19:00"), toAt: null, status: "PENDING", approvedMinutes: null }];
    await svc.finishOvertime("t1", "ot1", at("20:00"), "PERSON");

    const data = (write("overtimeRequest.updateMany")[0].args as { data: Row }).data;
    expect(data).toMatchObject({ toAt: at("20:00"), closedBy: "PERSON", insideMinutes: 30, outsideMinutes: 10, unknownMinutes: 20 });
    expect(data.approvedMinutes).toBeUndefined();
    expect(recordSystemAuditEvent).toHaveBeenCalledWith("t1", expect.objectContaining({ action: "attendance.overtime_finished" }));
  });

  it("fills the approved minutes, rate and amount when it was approved while running", async () => {
    points();
    h.requests = [{ id: "ot1", tenantId: "t1", membershipId: "emp", fromAt: at("19:00"), punchInAt: at("19:00"), toAt: null, status: "APPROVED", approvedMinutes: null }];
    await svc.finishOvertime("t1", "ot1", at("20:00"), "CUTOFF");

    const data = (write("overtimeRequest.updateMany")[0].args as { data: Row }).data;
    expect(data).toMatchObject({ closedBy: "CUTOFF", insideMinutes: 30, approvedMinutes: 30, ratePerHour: 100, amount: 50 });
  });

  it("approves 0 minutes when the time inside is under the minimum", async () => {
    points();
    h.policy = { ...h.policy, overtimeMinimumMinutes: 45 };
    h.requests = [{ id: "ot1", tenantId: "t1", membershipId: "emp", fromAt: at("19:00"), punchInAt: at("19:00"), toAt: null, status: "APPROVED", approvedMinutes: null }];
    await svc.finishOvertime("t1", "ot1", at("20:00"), "PERSON");
    const data = (write("overtimeRequest.updateMany")[0].args as { data: Row }).data;
    expect(data).toMatchObject({ approvedMinutes: 0, amount: 0 });
  });

  it("never sets approved minutes on a rejected request, and does nothing a second time", async () => {
    points();
    h.requests = [{ id: "ot1", tenantId: "t1", membershipId: "emp", fromAt: at("19:00"), punchInAt: at("19:00"), toAt: null, status: "REJECTED", approvedMinutes: null }];
    await svc.finishOvertime("t1", "ot1", at("20:00"), "PERSON");
    expect(h.requests[0].approvedMinutes).toBeNull();
    expect(h.requests[0].insideMinutes).toBe(30);

    h.writes = [];
    await svc.finishOvertime("t1", "ot1", at("21:00"), "CUTOFF");
    expect(write("overtimeRequest.updateMany")).toHaveLength(0);
    expect(h.requests[0].toAt).toEqual(at("20:00"));
  });
});

describe("decideOvertime", () => {
  function finished(extra: Row = {}) {
    h.requests = [{
      id: "ot1", tenantId: "t1", membershipId: "emp", recordId: "rec1",
      fromAt: at("19:00"), punchInAt: at("19:05"), toAt: at("21:00"),
      insideMinutes: 90, outsideMinutes: 10, unknownMinutes: 20,
      status: "PENDING", approvedMinutes: null, ...extra,
    }];
  }

  it("refuses a decision on your own overtime", async () => {
    finished();
    const r = await svc.decideOvertime(session("emp", "EMPLOYEE", "u-emp"), { requestId: "ot1", decision: "APPROVED" });
    expect(r).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(write("overtimeRequest.updateMany")).toHaveLength(0);
  });

  it("refuses an owner deciding their own", async () => {
    h.members.push({ id: "own2", userId: "u-own2", roleKey: "OWNER", status: "ACTIVE", displayName: "O2", reportingToId: null, departmentId: null });
    expect(await svc.overtimeDecisionRefusal(session("own2", "OWNER"), "own2")).not.toBeNull();
  });

  it("refuses a manager who is neither the person's manager nor their head", async () => {
    finished();
    const r = await svc.decideOvertime(session("other", "MANAGER"), { requestId: "ot1", decision: "APPROVED" });
    expect(r).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(write("overtimeRequest.updateMany")).toHaveLength(0);
  });

  it("lets the reporting manager, the department head and HR decide", async () => {
    h.members[0].reportingToId = "other";
    expect(await svc.overtimeDecisionRefusal(session("other", "MANAGER"), "emp")).toBeNull();
    expect(await svc.overtimeDecisionRefusal(session("mgr", "MANAGER"), "emp")).toBeNull();
    expect(await svc.overtimeDecisionRefusal(session("hr", "HR"), "emp")).toBeNull();
  });

  it("refuses a rejection without a reason", async () => {
    finished();
    const r = await svc.decideOvertime(session("mgr", "MANAGER"), { requestId: "ot1", decision: "REJECTED", reason: "  " });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/reason/i), code: "INVALID" });
    expect(write("overtimeRequest.updateMany")).toHaveLength(0);
  });

  it("refuses more minutes than the overtime lasted", async () => {
    finished();
    const r = await svc.decideOvertime(session("mgr", "MANAGER"), { requestId: "ot1", decision: "APPROVED", minutes: 200 });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/more than/), code: "INVALID" });
    expect(write("overtimeRequest.updateMany")).toHaveLength(0);
  });

  it("tells the second of two approvers it was already decided", async () => {
    finished();
    h.raceLost = true;
    const r = await svc.decideOvertime(session("mgr", "MANAGER"), { requestId: "ot1", decision: "REJECTED", reason: "Not agreed" });
    expect(r).toEqual({ ok: false, error: ALREADY_DECIDED, code: "CONFLICT" });
    expect(notify.overtimeDecision).not.toHaveBeenCalled();
  });

  it("snapshots the person's own rate over the company's: 90 min at 200 is 300", async () => {
    finished();
    h.members[0].overtimeRatePerHour = 200;
    const r = await svc.decideOvertime(session("hr", "HR"), { requestId: "ot1", decision: "APPROVED" });
    expect(r.ok).toBe(true);
    const { where, data } = write("overtimeRequest.updateMany")[0].args as { where: Row; data: Row };
    expect(where).toMatchObject({ id: "ot1", status: "PENDING" });
    expect(data).toMatchObject({ status: "APPROVED", approvedMinutes: 90, ratePerHour: 200, amount: 300, decidedById: "hr" });
    expect(notify.overtimeDecision).toHaveBeenCalledWith(expect.anything(), "u-emp", "APPROVED", 90, expect.any(String), undefined);
  });

  it("defaults to the time inside, but never past the whole minutes it lasted", async () => {
    finished({ toAt: new Date(at("20:30").getTime() + 40_000), insideMinutes: 91 });
    const r = await svc.decideOvertime(session("mgr", "MANAGER"), { requestId: "ot1", decision: "APPROVED" });
    expect(r.ok).toBe(true);
    const { data } = write("overtimeRequest.updateMany")[0].args as { data: Row };
    expect(data.approvedMinutes).toBe(90);
  });

  it("approves a running request without minutes; they come at the finish", async () => {
    finished({ toAt: null, insideMinutes: null, outsideMinutes: null, unknownMinutes: null });
    const r = await svc.decideOvertime(session("mgr", "MANAGER"), { requestId: "ot1", decision: "APPROVED", minutes: 500 });
    expect(r.ok).toBe(true);
    const { data } = write("overtimeRequest.updateMany")[0].args as { data: Row };
    expect(data.status).toBe("APPROVED");
    expect(data.approvedMinutes).toBeUndefined();
  });

  it("says NOT_FOUND for a request that is not in the company", async () => {
    finished();
    const r = await svc.decideOvertime(session("mgr", "MANAGER"), { requestId: "nope", decision: "APPROVED" });
    expect(r).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("refuses a request that is already decided", async () => {
    finished({ status: "APPROVED", approvedMinutes: 90 });
    const r = await svc.decideOvertime(session("mgr", "MANAGER"), { requestId: "ot1", decision: "REJECTED", reason: "x" });
    expect(r).toEqual({ ok: false, error: ALREADY_DECIDED, code: "CONFLICT" });
  });
});

describe("listOvertime", () => {
  it("hides the money from a manager and shows it to HR", async () => {
    h.requests = [{
      id: "ot1", tenantId: "t1", membershipId: "emp", recordId: "rec1",
      fromAt: at("19:00"), punchInAt: at("19:05"), toAt: at("21:00"),
      insideMinutes: 90, outsideMinutes: 10, unknownMinutes: 20,
      status: "APPROVED", approvedMinutes: 90, ratePerHour: 200, amount: 300,
      decisionReason: null,
    }];
    const asManager = await svc.listOvertime(session("mgr", "MANAGER"), { view: "team", month: "2026-12" });
    expect(asManager[0]).toMatchObject({ id: "ot1", name: "Ravi Kumar", workDate: "2026-12-05", amount: null, ratePerHour: null, running: false });
    const where = h.findManyWhere.at(-1) as Row;
    expect(where.membership).toBeDefined();
    expect(where.fromAt).toEqual({ gte: new Date("2026-11-30T18:30:00.000Z"), lt: new Date("2026-12-31T18:30:00.000Z") });

    const asHr = await svc.listOvertime(session("hr", "HR"), { view: "team", month: "2026-12" });
    expect(asHr[0]).toMatchObject({ amount: 300, ratePerHour: 200 });
    expect((h.findManyWhere.at(-1) as Row).membership).toBeUndefined();
  });
});

describe("overtimeMonthSummary", () => {
  it("is empty for anyone but company-wide roles", async () => {
    expect(await svc.overtimeMonthSummary(session("mgr", "MANAGER"), "2026-12")).toEqual({ rows: [], totalAmount: 0 });
  });
});

describe("overtimeStartedTitle", () => {
  it("keeps the title within 60 characters by shortening the name", () => {
    expect(overtimeStartedTitle("Ravi", "8:30 pm")).toBe("Ravi started overtime at 8:30 pm");
    const long = overtimeStartedTitle("A".repeat(80), "10:30 pm");
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith(" started overtime at 10:30 pm")).toBe(true);
  });
});
