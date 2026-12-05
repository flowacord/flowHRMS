/**
 * Overtime in payroll (spec 2026-12-05-overtime-design §6.10, §6.13):
 *
 * - approved overtime becomes an "Overtime" earning, and gross and net
 *   include it; no line when there are no approved minutes;
 * - a request still waiting for a decision (or approved while it still
 *   runs) blocks approval through `overtimeBlocker`;
 * - in HOURS mode a late day that reached a full day is not a late day.
 *
 * The preview runs over a stubbed reader; no database is touched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSession } from "@/lib/auth/types";
import {
  DEFAULT_LATE_POLICY,
  calculatePayrollLine,
  OVERTIME_EARNING_KEY,
  type AttendanceSummary,
  type SalaryStructureInput,
} from "@/lib/payroll/engine";
import { approvedOvertime, overtimeBlocker } from "@/lib/payroll/overtime";
import { summariseAttendance } from "@/lib/payroll/summary";

const h = vi.hoisted(() => ({
  policies: {} as Record<string, unknown>,
  settle: vi.fn(async () => {}),
}));

vi.mock("@/lib/overtime/settle", () => ({ settleOvertimeQuietly: h.settle }));

vi.mock("@/lib/db", () => ({
  getDb: () => {
    throw new Error("the test passes its own reader");
  },
}));
vi.mock("@/lib/policies", () => ({
  getPolicy: vi.fn(async (_tenantId: string, key: string) => h.policies[key] ?? null),
  getPolicyVersion: vi.fn(async () => 1),
}));

const { buildPayrollPreview } = await import("@/lib/payroll/service");

/* ------------------------------------------------------------------------
 * Engine
 * --------------------------------------------------------------------- */

const structure: SalaryStructureInput = {
  baseAmount: 30_000,
  components: [
    {
      key: "basic",
      name: "Basic",
      kind: "EARNING",
      calculation: "FIXED",
      isStatutory: false,
      prorated: true,
      amount: 30_000,
      percent: 0,
    },
    {
      key: "pf",
      name: "Provident fund",
      kind: "DEDUCTION",
      calculation: "FIXED",
      isStatutory: true,
      prorated: false,
      amount: 1_800,
      percent: 0,
    },
  ],
};

const fullMonth: AttendanceSummary = {
  calendarDays: 30,
  presentDays: 30,
  paidLeaveDays: 0,
  unpaidLeaveDays: 0,
  absentDays: 0,
  lateDays: 0,
  lateMinutes: 0,
};

describe("calculatePayrollLine with overtime", () => {
  it("adds an Overtime earning and counts it in gross and net", () => {
    const result = calculatePayrollLine({
      structure,
      attendance: fullMonth,
      policy: DEFAULT_LATE_POLICY,
      overtime: { minutes: 150, amount: 624.5 },
    });
    const line = result.earnings.find((e) => e.key === "approved_overtime");
    expect(line).toEqual({
      key: "approved_overtime",
      name: "Overtime",
      kind: "EARNING",
      isStatutory: false,
      fullAmount: 625,
      amount: 625,
      basis: "2:30 approved overtime",
    });
    expect(result.gross).toBe(30_000 + 625);
    expect(result.net).toBe(30_000 + 625 - 1_800);
  });

  it("adds no line when there are no approved minutes", () => {
    const result = calculatePayrollLine({
      structure,
      attendance: fullMonth,
      policy: DEFAULT_LATE_POLICY,
      overtime: { minutes: 0, amount: 0 },
    });
    expect(result.earnings.map((e) => e.key)).toEqual(["basic"]);
    expect(result.gross).toBe(30_000);
  });

  it("is not pro-rated by unpaid days", () => {
    const result = calculatePayrollLine({
      structure,
      attendance: { ...fullMonth, presentDays: 20, absentDays: 10 },
      policy: DEFAULT_LATE_POLICY,
      overtime: { minutes: 60, amount: 200 },
    });
    expect(result.earnings.find((e) => e.key === "approved_overtime")?.amount).toBe(200);
  });

  it("keeps a company's own 'overtime' pay item apart from approved overtime (final review T10)", () => {
    const own = {
      ...structure,
      components: [
        ...structure.components,
        { key: "overtime", name: "Fixed overtime allowance", kind: "EARNING" as const, calculation: "FIXED" as const, isStatutory: false, prorated: false, amount: 1_000, percent: 0 },
      ],
    };
    const result = calculatePayrollLine({
      structure: own,
      attendance: fullMonth,
      policy: DEFAULT_LATE_POLICY,
      overtime: { minutes: 60, amount: 200 },
    });
    expect(result.earnings.map((e) => e.key)).toEqual(["basic", "overtime", "approved_overtime"]);
    expect(new Set(result.earnings.map((e) => e.key)).size).toBe(3);
    expect(OVERTIME_EARNING_KEY).toBe("approved_overtime");
  });
});

/* ------------------------------------------------------------------------
 * Pure overtime helpers
 * --------------------------------------------------------------------- */

const req = (
  membershipId: string,
  status: "PENDING" | "APPROVED" | "REJECTED",
  approvedMinutes: number | null = null,
  ratePerHour: unknown = null,
  amount: unknown = null,
) => ({ membershipId, status, approvedMinutes, ratePerHour, amount });

describe("approvedOvertime", () => {
  it("sums approved minutes and amounts per person, ignoring pending and rejected", () => {
    const sums = approvedOvertime([
      req("m1", "APPROVED", 60, "200.00", "200.00"),
      req("m1", "APPROVED", 90, "200.00", "300.00"),
      req("m1", "PENDING"),
      req("m1", "REJECTED", 120, "200.00", "400.00"),
      req("m2", "APPROVED", 30, "150.00", "75.00"),
    ]);
    expect(sums.get("m1")).toEqual({ minutes: 150, amount: 500 });
    expect(sums.get("m2")).toEqual({ minutes: 30, amount: 75 });
  });

  it("works a missing amount out from the minutes and the snapshot rate", () => {
    const sums = approvedOvertime([req("m1", "APPROVED", 45, "250.00", null)]);
    // 45 min at ₹250/h = ₹187.50 → ₹188 (half up).
    expect(sums.get("m1")).toEqual({ minutes: 45, amount: 188 });
  });

  it("pays nothing for a missing rate and amount", () => {
    const sums = approvedOvertime([req("m1", "APPROVED", 45, null, null)]);
    expect(sums.get("m1")).toEqual({ minutes: 45, amount: 0 });
  });

  it("leaves out an approval whose minutes are not known yet", () => {
    const sums = approvedOvertime([req("m1", "APPROVED", null, "200.00", null)]);
    expect(sums.has("m1")).toBe(false);
  });
});

describe("overtimeBlocker", () => {
  it("is null when nothing is waiting", () => {
    expect(overtimeBlocker([req("m1", "APPROVED", 60), req("m1", "REJECTED")])).toBeNull();
  });

  it("counts requests waiting for a decision", () => {
    expect(overtimeBlocker([req("m1", "PENDING")])).toBe(
      "1 overtime request is waiting for a decision.",
    );
    expect(overtimeBlocker([req("m1", "PENDING"), req("m2", "PENDING")])).toBe(
      "2 overtime requests are waiting for a decision.",
    );
  });

  it("counts approvals still running with them", () => {
    expect(overtimeBlocker([req("m1", "APPROVED", null)])).toBe(
      "1 overtime request is waiting for a decision or still running.",
    );
    expect(overtimeBlocker([req("m1", "PENDING"), req("m2", "APPROVED", null)])).toBe(
      "2 overtime requests are waiting for a decision or still running.",
    );
  });
});

/* ------------------------------------------------------------------------
 * HOURS mode late days
 * --------------------------------------------------------------------- */

describe("summariseAttendance in HOURS mode", () => {
  const d = (key: string) => new Date(`${key}T00:00:00.000Z`);
  const late = (key: string, dayStatus?: "FULL" | "SHORT" | null) => ({
    workDate: d(key),
    checkInAt: new Date(`${key}T05:00:00.000Z`),
    lateMinutes: 60,
    exemptionStatus: "NONE",
    ...(dayStatus === undefined ? {} : { dayStatus }),
  });

  it("does not count a late day that reached a full day", () => {
    const summary = summariseAttendance({
      periodStart: d("2026-09-01"),
      periodEnd: d("2026-09-30"),
      calendar: { weeklyOffDays: [0], holidays: [] },
      weeklyOffDays: [0],
      records: [late("2026-09-01", "FULL"), late("2026-09-02", "SHORT"), late("2026-09-03", null), late("2026-09-04")],
      leave: [],
    });
    expect(summary.lateDays).toBe(3);
    expect(summary.lateMinutes).toBe(180);
  });
});

/* ------------------------------------------------------------------------
 * The preview
 * --------------------------------------------------------------------- */

const session = {
  tenant: { id: "t1", timezone: "Asia/Kolkata" },
  membership: { id: "admin", roleKey: "OWNER" },
} as unknown as AppSession;

const DEC = new Date(Date.UTC(2026, 11, 1));

interface Fake {
  members: Array<Record<string, unknown>>;
  attendance: Array<Record<string, unknown>>;
  lateDetails: Array<Record<string, unknown>>;
  overtime: Array<Record<string, unknown>>;
  overtimeWhere: Array<Record<string, unknown>>;
}

function member(id: string, name: string, shift: unknown = null) {
  return {
    id,
    employeeCode: null,
    hasOwnWeeklyOff: false,
    weeklyOffDays: [],
    user: { displayName: name },
    shift,
  };
}

function reader(f: Fake) {
  return {
    tenantMembership: { findMany: vi.fn(async () => f.members) },
    salaryComponent: {
      findMany: vi.fn(async () => [
        {
          id: "c-basic",
          key: "basic",
          name: "Basic",
          kind: "EARNING",
          calculation: "FIXED",
          isStatutory: false,
          prorated: false,
        },
      ]),
    },
    salaryStructure: {
      findMany: vi.fn(async () =>
        f.members.map((m) => ({
          membershipId: m.id,
          baseAmount: "31000",
          lines: [{ componentId: "c-basic", amount: "31000", percent: "0" }],
        })),
      ),
    },
    attendanceRecord: {
      findMany: vi.fn(async (args: { select: Record<string, unknown> }) =>
        "punches" in args.select ? f.lateDetails : f.attendance,
      ),
    },
    leaveRequest: { findMany: vi.fn(async () => []) },
    payrollRun: { findUnique: vi.fn(async () => null) },
    shift: { findFirst: vi.fn(async () => null) },
    overtimeRequest: {
      findMany: vi.fn(async (args: { where: Record<string, unknown> }) => {
        f.overtimeWhere.push(args.where);
        return f.overtime;
      }),
    },
  };
}

function fake(partial: Partial<Fake> = {}): Fake {
  return {
    members: [member("m1", "Asha")],
    attendance: [],
    lateDetails: [],
    overtime: [],
    overtimeWhere: [],
    ...partial,
  };
}

async function preview(f: Fake) {
  return buildPayrollPreview(session, DEC, reader(f) as never);
}

describe("buildPayrollPreview with overtime", () => {
  beforeEach(() => {
    h.policies = { payroll: { latesPerDeductedDay: 1, deductAbsentDays: false } };
    h.settle.mockClear();
  });

  it("settles the company's open visits first when read on its own, not inside a payroll transaction (I4/I5)", async () => {
    await preview(fake());
    expect(h.settle).not.toHaveBeenCalled();
    // On its own it reads through getDb, which this test leaves unusable:
    // the settle has already been asked for by then.
    await expect(buildPayrollPreview(session, DEC)).rejects.toThrow("the test passes its own reader");
    expect(h.settle).toHaveBeenCalledWith("t1", expect.any(String));
  });

  it("reads overtime that started in the period on the company's clock", async () => {
    const f = fake();
    await preview(f);
    expect(f.overtimeWhere[0]).toMatchObject({
      tenantId: "t1",
      fromAt: {
        gte: new Date("2026-11-30T18:30:00.000Z"),
        lt: new Date("2026-12-31T18:30:00.000Z"),
      },
    });
  });

  it("pays approved overtime on the person's line", async () => {
    const f = fake({
      overtime: [
        req("m1", "APPROVED", 120, "250.00", "500.00"),
        req("m1", "APPROVED", 30, "250.00", null),
        req("m1", "REJECTED", 60, "250.00", "250.00"),
      ],
    });
    const p = await preview(f);
    const line = p.lines[0].result!;
    expect(line.earnings.find((e) => e.key === "approved_overtime")).toMatchObject({
      amount: 625,
      basis: "2:30 approved overtime",
    });
    expect(line.gross).toBe(31_000 + 625);
    expect(p.grossTotal).toBe(31_000 + 625);
    expect(p.overtimeBlocker).toBeNull();
  });

  it("is blocked by a request waiting for a decision", async () => {
    const f = fake({ overtime: [req("m1", "PENDING")] });
    const p = await preview(f);
    expect(p.overtimeBlocker).toBe("1 overtime request is waiting for a decision.");
    expect(p.lines[0].result!.earnings.map((e) => e.key)).toEqual(["basic"]);
  });

  it("is blocked by an approval that is still running", async () => {
    const f = fake({ overtime: [req("m1", "APPROVED", null, "250.00", null)] });
    const p = await preview(f);
    expect(p.overtimeBlocker).toBe(
      "1 overtime request is waiting for a decision or still running.",
    );
  });

  it("is not blocked by someone the run leaves out", async () => {
    const f = fake({ overtime: [req("gone", "PENDING")] });
    const p = await preview(f);
    expect(p.overtimeBlocker).toBeNull();
  });

  it("in HOURS mode does not count a late day that reached a full day", async () => {
    h.policies.attendance = { dayCountedBy: "HOURS" };
    const shift = { startMinutes: 9 * 60, endMinutes: 17 * 60 }; // 8 hours
    const day = (key: string) => ({
      id: `r-${key}`,
      membershipId: "m1",
      workDate: new Date(`${key}T00:00:00.000Z`),
      checkInAt: new Date(`${key}T04:30:00.000Z`),
      lateMinutes: 60,
      reviewStatus: "NONE",
      exemptionStatus: "NONE",
    });
    const details = (key: string, workedHours: number) => ({
      id: `r-${key}`,
      checkInAt: new Date(`${key}T04:30:00.000Z`),
      checkOutAt: new Date(new Date(`${key}T04:30:00.000Z`).getTime() + workedHours * 3_600_000),
      policySnapshot: { shift },
      punches: [
        {
          kind: "REGULAR",
          checkInAt: new Date(`${key}T04:30:00.000Z`),
          checkOutAt: new Date(new Date(`${key}T04:30:00.000Z`).getTime() + workedHours * 3_600_000),
        },
      ],
    });
    const f = fake({
      attendance: [day("2026-12-01"), day("2026-12-02")],
      lateDetails: [details("2026-12-01", 8), details("2026-12-02", 7)],
    });
    const p = await preview(f);
    const line = p.lines[0].result!;
    // One late day (the short one) at one late per deducted day.
    expect(line.lateDeductionDays).toBe(1);
    expect(line.lateMinutes).toBe(60);
  });

  it("in SHIFT mode still counts every late day", async () => {
    const day = (key: string) => ({
      id: `r-${key}`,
      membershipId: "m1",
      workDate: new Date(`${key}T00:00:00.000Z`),
      checkInAt: new Date(`${key}T04:30:00.000Z`),
      lateMinutes: 60,
      reviewStatus: "NONE",
      exemptionStatus: "NONE",
    });
    const f = fake({ attendance: [day("2026-12-01"), day("2026-12-02")] });
    const p = await preview(f);
    expect(p.lines[0].result!.lateDeductionDays).toBe(2);
  });
});

describe("the reserved overtime pay item key (final review T10)", () => {
  it("can't be taken by a company's own pay item", async () => {
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/authz/guard", () => ({ checkAccess: vi.fn(async () => ({ session: {}, decision: { allowed: true } })) }));
    const { saveSalaryComponentAction } = await import("@/lib/payroll/structure-actions");
    const result = await saveSalaryComponentAction({
      key: "approved_overtime",
      name: "Overtime",
      kind: "EARNING",
      calculation: "FIXED",
    } as never);
    expect(result).toEqual({ ok: false, error: "That key is kept for approved overtime. Pick another." });
  });
});
