import { describe, expect, it } from "vitest";
import { autoCheckOutTime, workedMinutes } from "@/lib/attendance/policy";
import {
  WORK_POLICY_DEFAULTS,
  approvedMinutesRefusal,
  classifyPresence,
  cutoffAfter,
  dayStatus,
  effectiveRate,
  overtimeAmount,
  overtimeIntent,
  overtimeWindow,
  personalEnd,
  pointInside,
  readWorkPolicy,
  shiftLengthMinutes,
  watchEnded,
  watchLeftAt,
  workPolicyRefusal,
  type PresenceArea,
  type PresencePoint,
  type WorkPolicy,
} from "@/lib/overtime/policy";

const IST = "Asia/Kolkata";
/** An IST wall-clock moment in October 2026. */
const ist = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 9, day, hour, minute) - 330 * 60_000);

const SHIFT = { startMinutes: 10 * 60, endMinutes: 19 * 60 };

/** A policy with overtime fully set up. */
const OVERTIME_ON: WorkPolicy = {
  ...WORK_POLICY_DEFAULTS,
  autoCheckOut: true,
  lastCheckOutMinutes: 22 * 60,
  overtimeEnabled: true,
};

describe("readWorkPolicy", () => {
  it("gives the defaults for an empty value", () => {
    expect(readWorkPolicy({})).toEqual(WORK_POLICY_DEFAULTS);
    expect(readWorkPolicy(null)).toEqual(WORK_POLICY_DEFAULTS);
    expect(readWorkPolicy("nonsense")).toEqual(WORK_POLICY_DEFAULTS);
  });

  it("keeps today's behaviour by default", () => {
    expect(WORK_POLICY_DEFAULTS).toMatchObject({
      overtimeEnabled: false,
      dayCountedBy: "SHIFT",
      lastCheckOutMinutes: null,
      outsideAlertMinutes: 30,
      overtimeMinimumMinutes: 30,
      overtimeReminderMinutes: 30,
      overtimeRatePerHour: 0,
    });
  });

  it("clamps values to their limits", () => {
    const read = readWorkPolicy({ overtimeRatePerHour: -5, overtimeMinimumMinutes: 999 });
    expect(read.overtimeRatePerHour).toBe(0);
    expect(read.overtimeMinimumMinutes).toBe(240);
    expect(readWorkPolicy({ overtimeReminderMinutes: 1 }).overtimeReminderMinutes).toBe(5);
    expect(readWorkPolicy({ outsideAlertMinutes: 9999 }).outsideAlertMinutes).toBe(480);
    expect(readWorkPolicy({ lastCheckOutMinutes: 5000 }).lastCheckOutMinutes).toBe(1439);
  });

  it("ignores unrelated keys and invalid fields", () => {
    const read = readWorkPolicy({
      radiusM: 150,
      graceMinutes: 10,
      dayCountedBy: "WEEKS",
      overtimeEnabled: "yes",
      lastCheckOutMinutes: "22:00",
      autoCheckOut: true,
      autoCheckOutSince: "2026-10-01T00:00:00.000Z",
    });
    expect(read).toEqual({
      ...WORK_POLICY_DEFAULTS,
      autoCheckOut: true,
      autoCheckOutSince: "2026-10-01T00:00:00.000Z",
    });
    expect(read).not.toHaveProperty("radiusM");
  });
});

describe("workPolicyRefusal", () => {
  it("needs the permitted-area check for overtime", () => {
    expect(workPolicyRefusal(OVERTIME_ON, { geofenceOn: false })).toBe(
      "Overtime needs the Permitted-area check switched on in Module Management.",
    );
  });

  it("needs auto check-out for overtime", () => {
    expect(
      workPolicyRefusal({ ...OVERTIME_ON, autoCheckOut: false }, { geofenceOn: true }),
    ).toBe("Overtime needs Auto check-out switched on.");
  });

  it("needs a last check-out time for overtime", () => {
    expect(
      workPolicyRefusal({ ...OVERTIME_ON, lastCheckOutMinutes: null }, { geofenceOn: true }),
    ).toBe("Set a last check-out time to use overtime.");
  });

  it("needs auto check-out for a last check-out time", () => {
    expect(
      workPolicyRefusal(
        { ...WORK_POLICY_DEFAULTS, lastCheckOutMinutes: 1320 },
        { geofenceOn: false },
      ),
    ).toBe("The last check-out time works with Auto check-out. Switch it on first.");
  });

  it("accepts a valid policy", () => {
    expect(workPolicyRefusal(OVERTIME_ON, { geofenceOn: true })).toBeNull();
    expect(workPolicyRefusal(WORK_POLICY_DEFAULTS, { geofenceOn: false })).toBeNull();
  });
});

describe("shiftLengthMinutes", () => {
  it("measures a day shift", () => {
    expect(shiftLengthMinutes({ startMinutes: 600, endMinutes: 1140 })).toBe(540);
  });
  it("wraps a night shift past midnight", () => {
    expect(shiftLengthMinutes({ startMinutes: 1320, endMinutes: 360 })).toBe(480);
  });
  it("treats equal start and end as a full day", () => {
    expect(shiftLengthMinutes({ startMinutes: 600, endMinutes: 600 })).toBe(1440);
  });
});

describe("personalEnd", () => {
  it("in HOURS mode, a late arrival works the full length", () => {
    expect(
      personalEnd({ checkInAt: ist(12, 11), shift: SHIFT, timezone: IST, dayCountedBy: "HOURS" }),
    ).toEqual(ist(12, 20));
  });
  it("in HOURS mode, an early arrival still ends at the shift end", () => {
    expect(
      personalEnd({ checkInAt: ist(12, 9, 30), shift: SHIFT, timezone: IST, dayCountedBy: "HOURS" }),
    ).toEqual(ist(12, 19));
  });
  it("in SHIFT mode, is the shift end", () => {
    expect(
      personalEnd({ checkInAt: ist(12, 11), shift: SHIFT, timezone: IST, dayCountedBy: "SHIFT" }),
    ).toEqual(ist(12, 19));
  });
});

describe("cutoffAfter", () => {
  it("is the last check-out time the same day", () => {
    expect(
      cutoffAfter({ after: ist(12, 10), checkInAt: ist(12, 10), lastCheckOutMinutes: 1320, timezone: IST }),
    ).toEqual(ist(12, 22));
  });
  it("is null when the next one is too far from the check-in", () => {
    expect(
      cutoffAfter({ after: ist(12, 23), checkInAt: ist(12, 22), lastCheckOutMinutes: 1320, timezone: IST }),
    ).toBeNull();
  });
  it("is null without a last check-out time", () => {
    expect(
      cutoffAfter({ after: ist(12, 10), checkInAt: ist(12, 10), lastCheckOutMinutes: null, timezone: IST }),
    ).toBeNull();
  });
});

describe("autoCheckOutTime with personal end and cut-off", () => {
  const base = {
    autoCheckOut: true,
    autoCheckOutAfterMinutes: 0,
    autoCheckOutSince: null,
  };

  it("in HOURS mode, closes at the personal end", () => {
    expect(
      autoCheckOutTime({
        checkInAt: ist(12, 11),
        shiftEndMinutes: SHIFT.endMinutes,
        shiftStartMinutes: SHIFT.startMinutes,
        timezone: IST,
        policy: { ...base, dayCountedBy: "HOURS" },
      }),
    ).toEqual(ist(12, 20));
  });

  it("never goes past the last check-out time", () => {
    expect(
      autoCheckOutTime({
        checkInAt: ist(12, 11),
        shiftEndMinutes: SHIFT.endMinutes,
        shiftStartMinutes: SHIFT.startMinutes,
        timezone: IST,
        policy: { ...base, dayCountedBy: "HOURS", lastCheckOutMinutes: 1170 },
      }),
    ).toEqual(ist(12, 19, 30));
  });

  it("in HOURS mode without a shift start, uses the shift end", () => {
    expect(
      autoCheckOutTime({
        checkInAt: ist(12, 11),
        shiftEndMinutes: SHIFT.endMinutes,
        timezone: IST,
        policy: { ...base, dayCountedBy: "HOURS" },
      }),
    ).toEqual(ist(12, 19));
  });
});

describe("overtimeWindow", () => {
  it("runs from the auto check-out to the cut-off", () => {
    expect(
      overtimeWindow({ autoCheckOutAt: ist(12, 19), checkInAt: ist(12, 10), policy: OVERTIME_ON, timezone: IST }),
    ).toEqual({ from: ist(12, 19), until: ist(12, 22) });
  });
  it("is null with overtime off", () => {
    expect(
      overtimeWindow({
        autoCheckOutAt: ist(12, 19),
        checkInAt: ist(12, 10),
        policy: { ...OVERTIME_ON, overtimeEnabled: false },
        timezone: IST,
      }),
    ).toBeNull();
  });
  it("is null when the cut-off is not after the auto check-out", () => {
    expect(
      overtimeWindow({
        autoCheckOutAt: ist(12, 22),
        checkInAt: ist(12, 10),
        policy: OVERTIME_ON,
        timezone: IST,
      }),
    ).toBeNull();
  });
});

describe("overtimeIntent", () => {
  const window = { from: ist(12, 19), until: ist(12, 22) };
  const ok = {
    policy: OVERTIME_ON,
    roleKey: "EMPLOYEE",
    dayClosedByAuto: true,
    window,
    hasOvertime: false,
    now: ist(12, 20),
    outcome: "INSIDE" as const,
  };

  it("starts overtime inside the window", () => {
    expect(overtimeIntent(ok)).toEqual({ kind: "start", from: window.from, until: window.until });
  });
  it("is none for an owner", () => {
    expect(overtimeIntent({ ...ok, roleKey: "OWNER" })).toEqual({ kind: "none" });
  });
  it("is none when overtime is off, the day was not auto-closed, or there is no window", () => {
    expect(overtimeIntent({ ...ok, policy: { ...OVERTIME_ON, overtimeEnabled: false } })).toEqual({ kind: "none" });
    expect(overtimeIntent({ ...ok, dayClosedByAuto: false })).toEqual({ kind: "none" });
    expect(overtimeIntent({ ...ok, window: null })).toEqual({ kind: "none" });
  });
  it("is none before the window opens", () => {
    expect(overtimeIntent({ ...ok, now: ist(12, 18) })).toEqual({ kind: "none" });
  });
  it("refuses a second overtime", () => {
    expect(overtimeIntent({ ...ok, hasOvertime: true })).toEqual({
      kind: "refuse",
      error: "You've already done overtime today. Ask your manager if you worked again.",
    });
  });
  it("refuses after the last check-out time", () => {
    expect(overtimeIntent({ ...ok, now: ist(12, 22) })).toEqual({
      kind: "refuse",
      error: "The last check-out time has passed, so overtime can't start now.",
    });
  });
  it("refuses outside the work area", () => {
    for (const outcome of ["OUTSIDE", "UNCONFIRMED", "NOT_REQUIRED"] as const) {
      expect(overtimeIntent({ ...ok, outcome })).toEqual({
        kind: "refuse",
        error: "You're not inside the work area, so overtime can't start.",
      });
    }
  });
});

describe("presence", () => {
  const AREA: PresenceArea = { lat: 19.0, lng: 72.8, radiusM: 100 };
  const inside = (at: Date): PresencePoint => ({ at, lat: 19.0, lng: 72.8, accuracyM: 10 });
  // About 1.1 km north of the area.
  const outside = (at: Date): PresencePoint => ({ at, lat: 19.01, lng: 72.8, accuracyM: 10 });
  const every5 = (fromH: number, fromM: number, toH: number, toM: number) => {
    const list: Date[] = [];
    for (let t = ist(12, fromH, fromM).getTime(); t <= ist(12, toH, toM).getTime(); t += 5 * 60_000) {
      list.push(new Date(t));
    }
    return list;
  };

  it("pointInside reads inside, outside and unknown", () => {
    expect(pointInside(inside(ist(12, 19)), [AREA])).toBe(true);
    expect(pointInside(outside(ist(12, 19)), [AREA])).toBe(false);
    expect(pointInside({ ...inside(ist(12, 19)), accuracyM: 150 }, [AREA])).toBeNull();
    expect(pointInside({ ...inside(ist(12, 19)), isMocked: true }, [AREA])).toBeNull();
  });

  it("allows up to 50 m of accuracy beyond the radius", () => {
    // ~133 m north of the centre.
    const p: PresencePoint = { at: ist(12, 19), lat: 19.0012, lng: 72.8, accuracyM: 40 };
    expect(pointInside(p, [AREA])).toBe(true);
    expect(pointInside({ ...p, accuracyM: 10 }, [AREA])).toBe(false);
  });

  it("splits an evening into inside and outside minutes", () => {
    const points = [
      ...every5(19, 0, 20, 0).map(inside),
      ...every5(20, 5, 20, 25).map(outside),
      ...every5(20, 30, 21, 30).map(inside),
    ].reverse(); // unsorted on purpose
    expect(
      classifyPresence({ points, areas: [AREA], from: ist(12, 19), to: ist(12, 21, 30) }),
    ).toEqual({ insideMinutes: 125, outsideMinutes: 25, unknownMinutes: 0 });
  });

  it("counts a hole between points as unknown beyond 10 minutes", () => {
    const points = [inside(ist(12, 19)), inside(ist(12, 19, 40)), inside(ist(12, 19, 50))];
    expect(
      classifyPresence({ points, areas: [AREA], from: ist(12, 19), to: ist(12, 20) }),
    ).toEqual({ insideMinutes: 30, outsideMinutes: 0, unknownMinutes: 30 });
  });

  it("counts a poor-accuracy point as unknown", () => {
    const points = [{ ...inside(ist(12, 19)), accuracyM: 150 }];
    expect(
      classifyPresence({ points, areas: [AREA], from: ist(12, 19), to: ist(12, 19, 10) }),
    ).toEqual({ insideMinutes: 0, outsideMinutes: 0, unknownMinutes: 10 });
  });

  it("is all unknown with no points", () => {
    expect(
      classifyPresence({ points: [], areas: [AREA], from: ist(12, 19), to: ist(12, 21) }),
    ).toEqual({ insideMinutes: 0, outsideMinutes: 0, unknownMinutes: 120 });
  });

  it("watchEnded needs the two most recent points outside", () => {
    expect(watchEnded([outside(ist(12, 20)), outside(ist(12, 20, 5))], [AREA])).toBe(true);
    expect(watchEnded([outside(ist(12, 20)), inside(ist(12, 20, 5))], [AREA])).toBe(false);
    expect(watchEnded([outside(ist(12, 20))], [AREA])).toBe(false);
  });

  it("watchLeftAt is the second of the first two consecutive outside points", () => {
    const pts = [
      inside(ist(12, 20)),
      outside(ist(12, 21)),
      inside(ist(12, 22)),
      outside(ist(12, 23)),
      outside(ist(12, 24)),
      outside(ist(12, 25)),
    ];
    // Given in any order.
    expect(watchLeftAt([...pts].reverse(), [AREA])).toEqual(ist(12, 24));
    expect(watchLeftAt(pts.slice(0, 4), [AREA])).toBeNull();
  });

  it("watchLeftAt: unknown points break a pair, and one point sent twice is one point", () => {
    const vague = { ...outside(ist(12, 22)), accuracyM: 500 };
    expect(watchLeftAt([outside(ist(12, 21)), vague, outside(ist(12, 23))], [AREA])).toBeNull();
    expect(watchLeftAt([outside(ist(12, 21)), outside(ist(12, 21))], [AREA])).toBeNull();
    expect(watchLeftAt([outside(ist(12, 21)), outside(ist(12, 22))], [])).toBeNull();
  });
});

describe("dayStatus", () => {
  it("in HOURS mode, compares worked minutes with the shift length", () => {
    expect(dayStatus({ dayCountedBy: "HOURS", regularWorkedMinutes: 540, shiftLength: 540 })).toBe("FULL");
    expect(dayStatus({ dayCountedBy: "HOURS", regularWorkedMinutes: 500, shiftLength: 540 })).toBe("SHORT");
  });
  it("in SHIFT mode, has no status", () => {
    expect(dayStatus({ dayCountedBy: "SHIFT", regularWorkedMinutes: 500, shiftLength: 540 })).toBeNull();
  });
});

describe("money", () => {
  it("rounds the overtime amount to whole rupees", () => {
    expect(overtimeAmount(150, 120)).toBe(300);
    expect(overtimeAmount(50, 100)).toBe(83);
  });
  it("uses the person's rate when set", () => {
    const policy = { ...WORK_POLICY_DEFAULTS, overtimeRatePerHour: 100 };
    expect(effectiveRate(policy, 150)).toBe(150);
    expect(effectiveRate(policy, null)).toBe(100);
  });
});

describe("approvedMinutesRefusal", () => {
  const span = { fromAt: ist(12, 19), toAt: ist(12, 21), minimum: 30 };
  it("refuses below the minimum", () => {
    expect(approvedMinutesRefusal({ ...span, minutes: 20 })).toEqual(expect.any(String));
  });
  it("refuses more than the overtime lasted", () => {
    expect(approvedMinutesRefusal({ ...span, minutes: 121 })).toEqual(expect.any(String));
  });
  it("accepts a valid figure", () => {
    expect(approvedMinutesRefusal({ ...span, minutes: 90 })).toBeNull();
    expect(approvedMinutesRefusal({ ...span, minutes: 120 })).toBeNull();
  });
});

describe("workedMinutes and overtime", () => {
  it("leaves overtime out of the day's hours", () => {
    expect(
      workedMinutes(
        [
          { checkInAt: ist(12, 10), checkOutAt: ist(12, 19), kind: "REGULAR" },
          { checkInAt: ist(12, 20), checkOutAt: ist(12, 21), kind: "OVERTIME" },
        ],
        ist(12, 22),
      ),
    ).toBe(540);
  });
});

import {
  attendanceSaveRefusal,
  carriesOvertimeNow,
  earlierDayMayCarryOvertime,
  OVERTIME_RUNNING_REFUSAL,
  overtimeIsOn,
  readWorkPolicy as readWP,
  timeInsideShift,
  turnsOvertimeOff,
} from "@/lib/overtime/policy";

describe("attendanceSaveRefusal", () => {
  const on = readWP({ autoCheckOut: false, overtimeEnabled: true, lastCheckOutMinutes: 1260 });
  const ok = readWP({ autoCheckOut: true, overtimeEnabled: true, lastCheckOutMinutes: 1260 });
  const off = readWP({ autoCheckOut: true });
  const opts = (over: Partial<{ geofenceOn: boolean; previous: WorkPolicy; overtimeRunning: boolean; shifts: { name: string; startMinutes: number; endMinutes: number }[] }> = {}) => ({
    geofenceOn: true,
    previous: ok,
    shifts: [],
    overtimeRunning: false,
    ...over,
  });

  it("explains switching Auto check-out off", () => {
    expect(attendanceSaveRefusal({ autoCheckOut: false }, on, opts())).toMatch(/^To switch Auto check-out off/);
  });

  it("checks the geofence only when the patch switches overtime on (it was off)", () => {
    expect(attendanceSaveRefusal({ radiusM: 100 }, ok, opts({ geofenceOn: false }))).toBeNull();
    expect(attendanceSaveRefusal({ overtimeEnabled: true }, ok, opts({ geofenceOn: false, previous: off }))).toMatch(
      /Permitted-area/,
    );
  });

  it("lets a card that resends overtime on save while the geofence is off (I6)", () => {
    // Stored on, the Permitted-area check switched off later: re-saving the
    // card (which sends overtimeEnabled: true again) isn't a new switch-on.
    expect(attendanceSaveRefusal({ overtimeEnabled: true, overtimeMinimumMinutes: 30 }, ok, opts({ geofenceOn: false }))).toBeNull();
  });

  describe("a last check-out time inside a shift (I2)", () => {
    const night = { name: "Night", startMinutes: 22 * 60, endMinutes: 6 * 60 };
    const day = { name: "Day", startMinutes: 10 * 60, endMinutes: 19 * 60 };
    const at = (m: number) => readWP({ autoCheckOut: true, overtimeEnabled: true, lastCheckOutMinutes: m });

    it("refuses a time strictly inside any shift, overnight shifts included", () => {
      expect(attendanceSaveRefusal({ lastCheckOutMinutes: 23 * 60 }, at(23 * 60), opts({ shifts: [day, night] }))).toBe(
        "The last check-out time falls inside the Night shift (22:00–06:00). Pick a time outside every shift.",
      );
      expect(attendanceSaveRefusal({ lastCheckOutMinutes: 120 }, at(120), opts({ shifts: [day, night] }))).toMatch(
        /inside the Night shift/,
      );
      expect(attendanceSaveRefusal({ lastCheckOutMinutes: 12 * 60 }, at(12 * 60), opts({ shifts: [day, night] }))).toBe(
        "The last check-out time falls inside the Day shift (10:00–19:00). Pick a time outside every shift.",
      );
    });

    it("accepts a time at a shift's end or outside every shift", () => {
      expect(attendanceSaveRefusal({ lastCheckOutMinutes: 19 * 60 }, at(19 * 60), opts({ shifts: [day] }))).toBeNull();
      expect(attendanceSaveRefusal({ lastCheckOutMinutes: 60 }, at(60), opts({ shifts: [day] }))).toBeNull();
      expect(attendanceSaveRefusal({ lastCheckOutMinutes: 21 * 60 }, at(21 * 60), opts({ shifts: [day, night] }))).toBeNull();
    });

    it("is unchanged when no time is sent or the time is cleared", () => {
      expect(attendanceSaveRefusal({ radiusM: 100 }, at(12 * 60), opts({ shifts: [day] }))).toBeNull();
      const cleared = readWP({ autoCheckOut: true });
      expect(attendanceSaveRefusal({ lastCheckOutMinutes: null, overtimeEnabled: false }, cleared, opts({ shifts: [day] }))).toBeNull();
    });
  });

  describe("while someone's overtime is open (I5)", () => {
    it("refuses switching overtime off, clearing the time or switching Auto check-out off", () => {
      const running = opts({ overtimeRunning: true });
      expect(attendanceSaveRefusal({ overtimeEnabled: false }, { ...ok, overtimeEnabled: false }, running)).toBe(
        OVERTIME_RUNNING_REFUSAL,
      );
      expect(
        attendanceSaveRefusal({ lastCheckOutMinutes: null, overtimeEnabled: false }, readWP({ autoCheckOut: true }), running),
      ).toBe("Someone is working overtime right now. Try again after it ends.");
      expect(attendanceSaveRefusal({ autoCheckOut: false }, on, running)).toBe(OVERTIME_RUNNING_REFUSAL);
    });

    it("lets other saves through", () => {
      expect(attendanceSaveRefusal({ overtimeMinimumMinutes: 15 }, ok, opts({ overtimeRunning: true }))).toBeNull();
    });
  });
});

describe("turnsOvertimeOff", () => {
  const ok = readWP({ autoCheckOut: true, overtimeEnabled: true, lastCheckOutMinutes: 1260 });
  it("is true only for a real change that leaves overtime without an end", () => {
    expect(turnsOvertimeOff({ overtimeEnabled: false }, ok)).toBe(true);
    expect(turnsOvertimeOff({ lastCheckOutMinutes: null }, ok)).toBe(true);
    expect(turnsOvertimeOff({ autoCheckOut: false }, ok)).toBe(true);
    expect(turnsOvertimeOff({ overtimeEnabled: true, lastCheckOutMinutes: 1200 }, ok)).toBe(false);
    expect(turnsOvertimeOff({ overtimeEnabled: false }, readWP({}))).toBe(false);
  });
});

describe("timeInsideShift", () => {
  it("reads overnight shifts and leaves the edges out", () => {
    const night = { name: "N", startMinutes: 1320, endMinutes: 360 };
    expect(timeInsideShift(1380, night)).toBe(true);
    expect(timeInsideShift(120, night)).toBe(true);
    expect(timeInsideShift(1320, night)).toBe(false);
    expect(timeInsideShift(360, night)).toBe(false);
    expect(timeInsideShift(720, night)).toBe(false);
    const day = { name: "D", startMinutes: 600, endMinutes: 1140 };
    expect(timeInsideShift(720, day)).toBe(true);
    expect(timeInsideShift(1140, day)).toBe(false);
    expect(timeInsideShift(60, day)).toBe(false);
  });
});

describe("overtimeIsOn (I6)", () => {
  it("needs both the setting and the Permitted-area check", () => {
    const ok = readWP({ autoCheckOut: true, overtimeEnabled: true, lastCheckOutMinutes: 1260 });
    expect(overtimeIsOn(ok, true)).toBe(true);
    expect(overtimeIsOn(ok, false)).toBe(false);
    expect(overtimeIsOn(readWP({}), true)).toBe(false);
  });
});

describe("the earlier day after midnight (I1)", () => {
  const policy = readWP({ autoCheckOut: true, overtimeEnabled: true, lastCheckOutMinutes: 60 });
  // 5 Dec: in at 10:00 IST, closed at 19:00 IST by the auto check-out.
  const inAt = new Date("2026-12-05T04:30:00.000Z");
  const outAt = new Date("2026-12-05T13:30:00.000Z");
  const closed = {
    checkInAt: inAt,
    checkOutAt: outAt,
    policySnapshot: { autoCheckOut: { at: outAt.toISOString(), afterMinutes: 0, policyVersion: 1 } },
    punches: [{ kind: "REGULAR", checkInAt: inAt, checkOutAt: outAt }],
  };
  const TZ_ = "Asia/Kolkata";

  it("looks at the earlier day only when today can't hold overtime", () => {
    expect(earlierDayMayCarryOvertime(null)).toBe(true);
    expect(earlierDayMayCarryOvertime({ checkInAt: inAt, checkOutAt: null, policySnapshot: null })).toBe(false);
    expect(earlierDayMayCarryOvertime({ checkInAt: inAt, checkOutAt: outAt, policySnapshot: null })).toBe(true);
    expect(earlierDayMayCarryOvertime(closed)).toBe(false);
  });

  it("carries the overtime while its window (to 01:00) contains now", () => {
    const at = (iso: string) => carriesOvertimeNow({ record: closed, policy, timezone: TZ_, now: new Date(iso) });
    expect(at("2026-12-05T18:45:00.000Z")).toBe(true); // 00:15
    expect(at("2026-12-05T19:30:00.000Z")).toBe(false); // 01:00, the cut-off
    expect(carriesOvertimeNow({ record: { ...closed, policySnapshot: null }, policy, timezone: TZ_, now: new Date("2026-12-05T18:45:00.000Z") })).toBe(false);
  });

  it("carries an overtime visit still open on it", () => {
    const running = {
      ...closed,
      checkOutAt: null,
      punches: [...closed.punches, { kind: "OVERTIME", checkInAt: new Date("2026-12-05T18:45:00.000Z"), checkOutAt: null }],
    };
    expect(carriesOvertimeNow({ record: running, policy, timezone: TZ_, now: new Date("2026-12-05T19:10:00.000Z") })).toBe(true);
  });
});
