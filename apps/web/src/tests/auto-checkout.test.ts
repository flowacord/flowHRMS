import { describe, expect, it } from "vitest";
import {
  MAX_AUTO_CHECK_OUT_DELAY_MINUTES,
  autoCheckOutTime,
  isAutoCheckedOut,
  momentInTimezone,
  nextAutoCheckOutPolicy,
  workedMinutes,
} from "@/lib/attendance/policy";

const IST = "Asia/Kolkata";
/** An IST wall-clock moment on October 2026. */
const ist = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 9, day, hour, minute) - 330 * 60_000);

const ON = { autoCheckOut: true, autoCheckOutAfterMinutes: 0, autoCheckOutSince: null };
const DAY_END = 18 * 60 + 30;

describe("momentInTimezone", () => {
  it("reads a wall-clock time in the company's timezone", () => {
    expect(momentInTimezone("2026-10-12", DAY_END, IST)).toEqual(ist(12, 18, 30));
  });

  it("lands on the right side of a daylight-saving change", () => {
    // London is on BST (UTC+1) before 25 Oct 2026 and GMT after.
    expect(momentInTimezone("2026-10-24", 9 * 60, "Europe/London").toISOString()).toBe(
      "2026-10-24T08:00:00.000Z",
    );
    expect(momentInTimezone("2026-10-26", 9 * 60, "Europe/London").toISOString()).toBe(
      "2026-10-26T09:00:00.000Z",
    );
  });
});

describe("auto check-out time", () => {
  it("is never set while the company has the rule off", () => {
    for (const policy of [null, undefined, {}, { ...ON, autoCheckOut: false }]) {
      expect(
        autoCheckOutTime({ checkInAt: ist(12, 9, 40), shiftEndMinutes: DAY_END, timezone: IST, policy }),
      ).toBeNull();
    }
  });

  it("closes a forgotten day at the end of the shift", () => {
    // The case reported: checked in on 12 Oct, never checked out.
    expect(
      autoCheckOutTime({ checkInAt: ist(12, 9, 40), shiftEndMinutes: DAY_END, timezone: IST, policy: ON }),
    ).toEqual(ist(12, 18, 30));
  });

  it("adds the company's delay after the shift end", () => {
    expect(
      autoCheckOutTime({
        checkInAt: ist(12, 9, 40),
        shiftEndMinutes: DAY_END,
        timezone: IST,
        policy: { ...ON, autoCheckOutAfterMinutes: 90 },
      }),
    ).toEqual(ist(12, 20, 0));
  });

  it("never goes beyond the longest allowed delay", () => {
    expect(
      autoCheckOutTime({
        checkInAt: ist(12, 9, 40),
        shiftEndMinutes: DAY_END,
        timezone: IST,
        policy: { ...ON, autoCheckOutAfterMinutes: 10_000 },
      }),
    ).toEqual(new Date(ist(12, 18, 30).getTime() + MAX_AUTO_CHECK_OUT_DELAY_MINUTES * 60_000));
  });

  it("follows a night shift into the next morning", () => {
    expect(
      autoCheckOutTime({ checkInAt: ist(12, 21, 55), shiftEndMinutes: 6 * 60, timezone: IST, policy: ON }),
    ).toEqual(ist(13, 6, 0));
  });

  it("leaves alone a check-in made after the shift had already ended", () => {
    // 20:00 on a 09:30–18:30 shift: the next end is 22½ hours away, so
    // there is no end of THIS shift to close it at.
    expect(
      autoCheckOutTime({ checkInAt: ist(12, 20, 0), shiftEndMinutes: DAY_END, timezone: IST, policy: ON }),
    ).toBeNull();
  });

  it("does not reach back to visits begun before the rule was switched on", () => {
    const policy = { ...ON, autoCheckOutSince: ist(27, 11, 0).toISOString() };
    expect(
      autoCheckOutTime({ checkInAt: ist(12, 9, 40), shiftEndMinutes: DAY_END, timezone: IST, policy }),
    ).toBeNull();
    expect(
      autoCheckOutTime({ checkInAt: ist(27, 11, 5), shiftEndMinutes: DAY_END, timezone: IST, policy }),
    ).toEqual(ist(27, 18, 30));
  });

  it("counts the hours up to the automatic check-out", () => {
    const at = autoCheckOutTime({
      checkInAt: ist(12, 9, 30),
      shiftEndMinutes: DAY_END,
      timezone: IST,
      policy: ON,
    });
    expect(workedMinutes([{ checkInAt: ist(12, 9, 30), checkOutAt: at }], ist(27, 9))).toBe(9 * 60);
  });
});

describe("switching the rule on and off", () => {
  const now = ist(27, 11, 0);

  it("starts from the moment it is switched on", () => {
    expect(
      nextAutoCheckOutPolicy(null, { autoCheckOut: true, autoCheckOutAfterMinutes: 30 }, now),
    ).toEqual({ autoCheckOut: true, autoCheckOutAfterMinutes: 30, autoCheckOutSince: now.toISOString() });
  });

  it("keeps its start while it stays on, so changing the delay reaches back no further", () => {
    const since = ist(20, 10).toISOString();
    expect(
      nextAutoCheckOutPolicy(
        { autoCheckOut: true, autoCheckOutAfterMinutes: 0, autoCheckOutSince: since },
        { autoCheckOut: true, autoCheckOutAfterMinutes: 60 },
        now,
      ).autoCheckOutSince,
    ).toBe(since);
  });

  it("starts afresh when switched off and on again", () => {
    const off = nextAutoCheckOutPolicy(
      { autoCheckOut: true, autoCheckOutSince: ist(20, 10).toISOString() },
      { autoCheckOut: false, autoCheckOutAfterMinutes: 0 },
      now,
    );
    expect(off.autoCheckOutSince).toBeNull();
    expect(
      nextAutoCheckOutPolicy(off, { autoCheckOut: true, autoCheckOutAfterMinutes: 0 }, now)
        .autoCheckOutSince,
    ).toBe(now.toISOString());
  });
});

describe("telling an automatic check-out from a tap", () => {
  const at = ist(12, 18, 30);
  const snapshot = { autoCheckOut: { at: at.toISOString(), afterMinutes: 0, policyVersion: 3 } };

  it("says so while the check-out is the one the rule wrote", () => {
    expect(isAutoCheckedOut({ checkOutAt: at, policySnapshot: snapshot })).toBe(true);
  });

  it("does not once the person came back and checked out themselves", () => {
    expect(isAutoCheckedOut({ checkOutAt: ist(12, 21), policySnapshot: snapshot })).toBe(false);
    expect(isAutoCheckedOut({ checkOutAt: null, policySnapshot: snapshot })).toBe(false);
  });

  it("is false for ordinary records", () => {
    expect(isAutoCheckedOut({ checkOutAt: at, policySnapshot: null })).toBe(false);
    expect(isAutoCheckedOut({ checkOutAt: at, policySnapshot: { v: 2 } })).toBe(false);
  });
});
