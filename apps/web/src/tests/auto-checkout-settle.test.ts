/**
 * settleAutoCheckOuts with the database stubbed: REGULAR visits close by the
 * personal end / cut-off, OVERTIME visits only at the day's cut-off (never
 * the shift end), and finishing the overtime is called after the close.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  policy: {} as Record<string, unknown>,
  open: [] as Row[],
  punchUpdates: [] as Array<{ id: string; at: Date }>,
  recordUpdates: [] as Array<{ id: string; data: Row }>,
  finish: vi.fn(),
  fill: vi.fn(),
  /** Approved, finished requests that never got their minutes. */
  unpaid: [] as Row[],
  /** Overtime requests whose visit is closed but never finished. */
  stuck: [] as Row[],
  findArgs: [] as Row[],
  requestArgs: [] as Row[],
}));

vi.mock("@/lib/policies", () => ({
  getPolicy: vi.fn(async () => h.policy),
  getPolicyVersion: vi.fn(async () => 3),
}));
vi.mock("@/lib/audit", () => ({ recordSystemAuditEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/overtime/service", () => ({ finishOvertime: h.finish, fillApprovedMinutes: h.fill }));
vi.mock("@/lib/db", () => {
  const tx = {
    attendancePunch: {
      updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { checkOutAt: Date } }) => {
        h.punchUpdates.push({ id: where.id, at: data.checkOutAt });
        return { count: 1 };
      }),
    },
    attendanceRecord: {
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        h.recordUpdates.push({ id: where.id, data });
        return {};
      }),
    },
  };
  const db = {
    attendancePunch: {
      findMany: vi.fn(async (args: Row) => {
        h.findArgs.push(args);
        return h.open;
      }),
    },
    overtimeRequest: {
      findMany: vi.fn(async (args: Row) => {
        h.requestArgs.push(args);
        return (args.where as Row).status === "APPROVED" ? h.unpaid : h.stuck;
      }),
    },
    shift: { findFirst: vi.fn(async () => null) },
    $transaction: async (cb: (t: typeof tx) => unknown) => cb(tx),
  };
  return { getDb: () => db };
});

import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";

const IST = "Asia/Kolkata";
/** 5 Dec 2026 at hh:mm in IST. */
const ist = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 5, hh, mm) - 330 * 60_000);
const SHIFT = { startMinutes: 9 * 60, endMinutes: 18 * 60, graceMinutes: 10 };

function punch(over: Row & { checkInAt: Date }): Row {
  return {
    id: "p1",
    sequence: 1,
    kind: "REGULAR",
    checkOutAt: null,
    overtimeRequest: null,
    record: {
      id: "r1",
      membershipId: "m1",
      checkInAt: over.checkInAt,
      policySnapshot: { shift: SHIFT },
      membership: { shift: null },
    },
    ...over,
  };
}

const run = (now: Date) => settleAutoCheckOuts({ tenantId: "t1", timezone: IST, now });

beforeEach(() => {
  h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0 };
  h.open = [];
  h.punchUpdates = [];
  h.recordUpdates = [];
  h.stuck = [];
  h.unpaid = [];
  h.fill.mockReset();
  h.fill.mockResolvedValue(undefined);
  h.findArgs = [];
  h.requestArgs = [];
  h.finish.mockReset();
  h.finish.mockResolvedValue(undefined);
});

describe("settleAutoCheckOuts", () => {
  it("closes a REGULAR visit by the personal end in HOURS mode (11:00 + 9h = 20:00)", async () => {
    h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0, dayCountedBy: "HOURS" };
    h.open = [punch({ checkInAt: ist(11) })];
    const closed = await run(ist(21));
    expect(closed).toHaveLength(1);
    expect(h.punchUpdates).toEqual([{ id: "p1", at: ist(20) }]);
  });

  it("closes a REGULAR visit at the cut-off when it is earlier than the end plus delay", async () => {
    h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 60, lastCheckOutMinutes: 19 * 60 + 30 };
    // shift ends 19:00, so end plus the 60 minute delay is 20:00; the cut-off is earlier
    h.open = [
      punch({
        checkInAt: ist(10),
        record: {
          id: "r1",
          membershipId: "m1",
          checkInAt: ist(10),
          policySnapshot: { shift: { ...SHIFT, endMinutes: 19 * 60 } },
          membership: { shift: null },
        },
      }),
    ];
    const closed = await run(ist(21));
    expect(h.punchUpdates).toEqual([{ id: "p1", at: ist(19, 30) }]);
    // Marked as ended by the company's last check-out time, for the screens' words.
    expect(closed[0].byCutoff).toBe(true);
    expect(h.recordUpdates[0].data.policySnapshot).toMatchObject({
      autoCheckOut: { at: ist(19, 30).toISOString(), byCutoff: true },
    });
  });

  it("does not mark a shift-end auto check-out as the cut-off", async () => {
    h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0, lastCheckOutMinutes: 22 * 60 };
    h.open = [punch({ checkInAt: ist(10) })];
    const closed = await run(ist(21));
    expect(closed[0].byCutoff).toBe(false);
    expect((h.recordUpdates[0].data.policySnapshot as Row).autoCheckOut).not.toHaveProperty("byCutoff");
  });

  it("uses the day's first check-in for the cut-off of a later visit", async () => {
    h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0, lastCheckOutMinutes: 22 * 60 };
    h.open = [
      punch({
        id: "p2",
        sequence: 2,
        checkInAt: ist(21, 30),
        record: {
          id: "r1",
          membershipId: "m1",
          checkInAt: ist(10),
          policySnapshot: { shift: SHIFT },
          membership: { shift: null },
        },
      }),
    ];
    await run(ist(22, 5));
    expect(h.punchUpdates).toEqual([{ id: "p2", at: ist(22) }]);
  });

  it("does not auto-close a visit opened after the day's cut-off", async () => {
    h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0, lastCheckOutMinutes: 22 * 60 };
    h.open = [
      punch({
        id: "p3",
        sequence: 2,
        checkInAt: ist(22, 30),
        record: {
          id: "r1",
          membershipId: "m1",
          checkInAt: ist(10),
          policySnapshot: { shift: SHIFT },
          membership: { shift: null },
        },
      }),
    ];
    await run(ist(23, 30));
    expect(h.punchUpdates).toEqual([]);
  });

  it("clamps an out-of-range stored cut-off", async () => {
    h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0, lastCheckOutMinutes: 5000 };
    h.open = [punch({ checkInAt: ist(10) })];
    await run(ist(23, 59));
    // clamped to 23:59, so the shift end (18:00) is earlier and wins
    expect(h.punchUpdates).toEqual([{ id: "p1", at: ist(18) }]);
  });

  describe("OVERTIME visits", () => {
    const overtime = () =>
      punch({
        id: "o1",
        sequence: 2,
        kind: "OVERTIME",
        checkInAt: ist(18, 30),
        overtimeRequest: { id: "req1" },
      });

    beforeEach(() => {
      h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0, lastCheckOutMinutes: 22 * 60 };
    });

    it("stays open before the cut-off, even past the shift end", async () => {
      h.open = [overtime()];
      await run(ist(21));
      expect(h.punchUpdates).toEqual([]);
      expect(h.finish).not.toHaveBeenCalled();
    });

    it("closes at the cut-off and finishes the request as CUTOFF", async () => {
      h.open = [overtime()];
      const closed = await run(ist(22, 5));
      expect(h.punchUpdates).toEqual([{ id: "o1", at: ist(22) }]);
      expect(h.finish).toHaveBeenCalledWith("t1", "req1", ist(22), "CUTOFF");
      // the record's check-out moves, the auto check-out mark does not
      expect(h.recordUpdates).toEqual([{ id: "r1", data: { checkOutAt: ist(22) } }]);
      expect(closed).toEqual([]);
    });

    it("is left open when it began after the cut-off", async () => {
      h.open = [{ ...overtime(), checkInAt: ist(22, 30) }];
      await run(ist(23, 30));
      expect(h.punchUpdates).toEqual([]);
      expect(h.finish).not.toHaveBeenCalled();
    });

    it("is never closed at the shift end when there is no cut-off", async () => {
      h.policy = { autoCheckOut: true, autoCheckOutAfterMinutes: 0 };
      h.open = [overtime()];
      await run(ist(23, 30));
      expect(h.punchUpdates).toEqual([]);
    });

    it("a failure finishing does not stop the next visit settling", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      h.finish.mockRejectedValue(new Error("boom"));
      h.open = [overtime(), punch({ id: "p9", checkInAt: ist(10) })];
      const closed = await run(ist(22, 5));
      expect(closed).toHaveLength(1);
      expect(h.punchUpdates.map((u) => u.id)).toEqual(["o1", "p9"]);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  describe("with Auto check-out switched off (final review I5)", () => {
    const overtime = (checkInAt = ist(18, 30)) =>
      punch({ id: "o1", sequence: 2, kind: "OVERTIME", checkInAt, overtimeRequest: { id: "req1" } });

    it("still closes an open overtime visit at the day's cut-off, and only looks at overtime", async () => {
      h.policy = { autoCheckOut: false, lastCheckOutMinutes: 22 * 60 };
      h.open = [overtime(), punch({ id: "p9", checkInAt: ist(10) })];
      const closed = await run(ist(22, 5));
      expect(h.findArgs[0]).toMatchObject({ where: { kind: "OVERTIME", checkOutAt: null } });
      // The regular visit is not closed: the auto check-out rule is off.
      expect(h.punchUpdates).toEqual([{ id: "o1", at: ist(22) }]);
      expect(h.finish).toHaveBeenCalledWith("t1", "req1", ist(22), "CUTOFF");
      expect(closed).toEqual([]);
    });

    it("closes one with no cut-off once older than a working stretch can be", async () => {
      h.policy = { autoCheckOut: false };
      h.open = [overtime()];
      // In at 18:30; 18 hours on is 12:30 the next day.
      const later = new Date(ist(18, 30).getTime() + 19 * 3_600_000);
      await run(later);
      const end = new Date(ist(18, 30).getTime() + 18 * 3_600_000);
      expect(h.punchUpdates).toEqual([{ id: "o1", at: end }]);
      expect(h.finish).toHaveBeenCalledWith("t1", "req1", end, "CUTOFF");
    });

    it("leaves one with no cut-off open while it could still be a working stretch", async () => {
      h.policy = { autoCheckOut: false };
      h.open = [overtime()];
      await run(ist(23, 30));
      expect(h.punchUpdates).toEqual([]);
    });

    it("also closes an overtime visit without a policy at all", async () => {
      h.policy = null as unknown as Row;
      h.open = [overtime()];
      await run(new Date(ist(18, 30).getTime() + 19 * 3_600_000));
      expect(h.punchUpdates).toHaveLength(1);
    });
  });

  describe("unfinished overtime (final review I5: self-heal)", () => {
    it("finishes a request whose visit is closed but toAt is still empty", async () => {
      h.stuck = [
        { id: "req7", punch: { checkOutAt: ist(20), checkOutOutcome: "INSIDE" } },
        { id: "req8", punch: { checkOutAt: ist(22), checkOutOutcome: null } },
      ];
      await settleAutoCheckOuts({ tenantId: "t1", timezone: IST, now: ist(23), membershipId: "m1" });
      expect(h.requestArgs[0]).toMatchObject({
        where: { tenantId: "t1", toAt: null, membershipId: "m1", punch: { checkOutAt: { not: null } } },
      });
      expect(h.finish).toHaveBeenCalledWith("t1", "req7", ist(20), "PERSON");
      expect(h.finish).toHaveBeenCalledWith("t1", "req8", ist(22), "CUTOFF");
    });

    it("fills the minutes of an approved, finished request that has none", async () => {
      h.unpaid = [{ id: "req9" }, { id: "req10" }];
      await settleAutoCheckOuts({ tenantId: "t1", timezone: IST, now: ist(23), membershipId: "m1" });
      expect(h.requestArgs[1]).toMatchObject({
        where: {
          tenantId: "t1",
          status: "APPROVED",
          approvedMinutes: null,
          toAt: { not: null },
          membershipId: "m1",
          punch: { checkOutAt: { not: null } },
        },
      });
      expect(h.fill).toHaveBeenCalledWith("t1", "req9");
      expect(h.fill).toHaveBeenCalledWith("t1", "req10");
      // Same rows in the same order every time.
      expect(h.requestArgs[1]).toMatchObject({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      expect(h.requestArgs[0]).toMatchObject({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    });

    it("does nothing for approved requests when none is waiting, and with Auto check-out off", async () => {
      h.policy = { autoCheckOut: false };
      await run(ist(23));
      expect(h.fill).not.toHaveBeenCalled();
      h.unpaid = [{ id: "req9" }];
      await run(ist(23));
      expect(h.fill).toHaveBeenCalledWith("t1", "req9");
    });

    it("a failure filling the minutes is logged, the next one still runs, nothing is thrown", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      h.unpaid = [{ id: "req9" }, { id: "req10" }];
      h.fill.mockRejectedValueOnce(new Error("boom"));
      await expect(run(ist(23))).resolves.toEqual([]);
      expect(h.fill).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[0][0]).toContain("[overtime]");
      spy.mockRestore();
    });

    it("runs with Auto check-out off too, and a failure is logged, not thrown", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      h.policy = { autoCheckOut: false };
      h.stuck = [{ id: "req7", punch: { checkOutAt: ist(20), checkOutOutcome: "INSIDE" } }];
      h.finish.mockRejectedValue(new Error("boom"));
      await expect(run(ist(23))).resolves.toEqual([]);
      expect(spy.mock.calls[0][0]).toContain("[overtime]");
      spy.mockRestore();
    });
  });
});
