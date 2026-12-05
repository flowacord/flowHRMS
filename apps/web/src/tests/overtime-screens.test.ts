import { describe, expect, it } from "vitest";
import {
  OVERTIME_CSV_HEADERS,
  closedDayStatus,
  dayStatusChip,
  lateMadeUpNote,
  monthLabel,
  monthOptions,
  outsideAreaChip,
  overtimeCsvFilename,
  overtimeStatusChip,
  overtimeSummaryCsv,
  overtimeTimeRange,
  resolveMonth,
} from "@/lib/overtime/screens";

const TZ = "Asia/Kolkata";

describe("resolveMonth", () => {
  // 5 Dec 2026, 10:00 IST.
  const now = new Date("2026-12-05T04:30:00Z");

  it("keeps a valid month up to the current one", () => {
    expect(resolveMonth("2026-11", now, TZ)).toBe("2026-11");
    expect(resolveMonth("2026-12", now, TZ)).toBe("2026-12");
    expect(resolveMonth("2025-01", now, TZ)).toBe("2025-01");
  });

  it("falls back to the current month in the company's timezone", () => {
    expect(resolveMonth(undefined, now, TZ)).toBe("2026-12");
    expect(resolveMonth(null, now, TZ)).toBe("2026-12");
    expect(resolveMonth("", now, TZ)).toBe("2026-12");
    expect(resolveMonth("2026-13", now, TZ)).toBe("2026-12");
    expect(resolveMonth("2026-1", now, TZ)).toBe("2026-12");
    expect(resolveMonth("nonsense", now, TZ)).toBe("2026-12");
    expect(resolveMonth("2026-11-01", now, TZ)).toBe("2026-12");
  });

  it("treats a month that has not started as the current one", () => {
    expect(resolveMonth("2027-01", now, TZ)).toBe("2026-12");
  });

  it("reads the month on the company's clock, not UTC", () => {
    // 30 Nov 2026 20:00 UTC is already 1 Dec in India.
    expect(resolveMonth(undefined, new Date("2026-11-30T20:00:00Z"), TZ)).toBe("2026-12");
    expect(resolveMonth(undefined, new Date("2026-11-30T20:00:00Z"), "UTC")).toBe("2026-11");
  });

  it("takes only the first value of a repeated parameter", () => {
    expect(resolveMonth(["2026-10", "2026-11"], now, TZ)).toBe("2026-10");
  });
});

describe("monthLabel and monthOptions", () => {
  it("names the month", () => {
    expect(monthLabel("2026-12")).toBe("December 2026");
  });

  it("lists the last twelve months, newest first", () => {
    const options = monthOptions("2026-02");
    expect(options).toHaveLength(12);
    expect(options[0]).toEqual({ value: "2026-02", label: "February 2026" });
    expect(options[1].value).toBe("2026-01");
    expect(options[2].value).toBe("2025-12");
    expect(options[11].value).toBe("2025-03");
  });

  it("keeps an older chosen month in the list", () => {
    const options = monthOptions("2026-12", "2024-06");
    expect(options).toHaveLength(13);
    expect(options[12]).toEqual({ value: "2024-06", label: "June 2024" });
  });
});

describe("outsideAreaChip", () => {
  it("flags time outside over the company's limit", () => {
    expect(outsideAreaChip({ outsideAreaMinutes: 65 }, 30)).toEqual({
      key: "outside-area-time",
      label: "Outside area 1:05",
      tone: "warning",
    });
  });

  it("says nothing at or under the limit", () => {
    expect(outsideAreaChip({ outsideAreaMinutes: 30 }, 30)).toBeNull();
    expect(outsideAreaChip({ outsideAreaMinutes: 5 }, 30)).toBeNull();
  });

  it("says nothing when the limit is off (0)", () => {
    expect(outsideAreaChip({ outsideAreaMinutes: 300 }, 0)).toBeNull();
  });

  it("says nothing when the minutes are unknown", () => {
    expect(outsideAreaChip(null, 30)).toBeNull();
    expect(outsideAreaChip(undefined, 30)).toBeNull();
    expect(outsideAreaChip({ v: 1, segments: [], flags: [] }, 30)).toBeNull();
    expect(outsideAreaChip({ outsideAreaMinutes: "90" }, 30)).toBeNull();
  });
});

describe("closedDayStatus", () => {
  const shift = { startMinutes: 9 * 60, endMinutes: 18 * 60 }; // 9 hours
  const at = (hhmm: string) => new Date(`2026-12-04T${hhmm}:00+05:30`);

  it("is Full when the regular hours reach the shift length", () => {
    expect(
      closedDayStatus({
        dayCountedBy: "HOURS",
        record: {
          checkInAt: at("10:00"),
          checkOutAt: at("19:00"),
          punches: [{ kind: "REGULAR", checkInAt: at("10:00"), checkOutAt: at("19:00") }],
          policySnapshot: null,
        },
        fallbackShift: shift,
      }),
    ).toBe("FULL");
  });

  it("is Short under the shift length, overtime left out", () => {
    expect(
      closedDayStatus({
        dayCountedBy: "HOURS",
        record: {
          checkInAt: at("10:00"),
          checkOutAt: at("21:00"),
          punches: [
            { kind: "REGULAR", checkInAt: at("10:00"), checkOutAt: at("18:00") },
            { kind: "OVERTIME", checkInAt: at("18:30"), checkOutAt: at("21:00") },
          ],
          policySnapshot: null,
        },
        fallbackShift: shift,
      }),
    ).toBe("SHORT");
  });

  it("uses the shift recorded with the check-in over the fallback", () => {
    expect(
      closedDayStatus({
        dayCountedBy: "HOURS",
        record: {
          checkInAt: at("10:00"),
          checkOutAt: at("18:00"),
          punches: [{ kind: "REGULAR", checkInAt: at("10:00"), checkOutAt: at("18:00") }],
          policySnapshot: { shift: { startMinutes: 10 * 60, endMinutes: 18 * 60, graceMinutes: 0 } },
        },
        fallbackShift: shift,
      }),
    ).toBe("FULL");
  });

  it("shows nothing until the day is closed (overtime running, or not checked out)", () => {
    expect(
      closedDayStatus({
        dayCountedBy: "HOURS",
        record: {
          checkInAt: at("10:00"),
          checkOutAt: null,
          punches: [
            { kind: "REGULAR", checkInAt: at("10:00"), checkOutAt: at("12:00") },
            { kind: "OVERTIME", checkInAt: at("19:00"), checkOutAt: null },
          ],
          policySnapshot: null,
        },
        fallbackShift: shift,
      }),
    ).toBeNull();
  });

  it("shows nothing when days follow the shift", () => {
    expect(
      closedDayStatus({
        dayCountedBy: "SHIFT",
        record: {
          checkInAt: at("10:00"),
          checkOutAt: at("12:00"),
          punches: [{ kind: "REGULAR", checkInAt: at("10:00"), checkOutAt: at("12:00") }],
          policySnapshot: null,
        },
        fallbackShift: shift,
      }),
    ).toBeNull();
  });
});

describe("lateMadeUpNote", () => {
  it("says a late day was made up once it reached Full", () => {
    expect(lateMadeUpNote(45, "FULL")).toBe("Late by 45 min — made up by working longer.");
  });

  it("says nothing for a Short day, an on-time day, or a day counted by the shift", () => {
    expect(lateMadeUpNote(45, "SHORT")).toBeNull();
    expect(lateMadeUpNote(0, "FULL")).toBeNull();
    expect(lateMadeUpNote(45, null)).toBeNull();
  });
});

describe("chips", () => {
  it("labels the day status", () => {
    expect(dayStatusChip("FULL")).toEqual({ key: "day-full", label: "Full", tone: "success" });
    expect(dayStatusChip("SHORT")).toEqual({ key: "day-short", label: "Short", tone: "warning" });
  });

  it("labels the overtime status", () => {
    expect(overtimeStatusChip("PENDING").label).toBe("Pending review");
    expect(overtimeStatusChip("APPROVED").label).toBe("Approved");
    expect(overtimeStatusChip("REJECTED").label).toBe("Rejected");
  });
});

describe("overtimeTimeRange", () => {
  it("shows from and to in the company's timezone", () => {
    expect(
      overtimeTimeRange({ fromAt: "2026-12-04T13:30:00Z", toAt: "2026-12-04T16:00:00Z" }, TZ),
    ).toBe("7:00 pm – 9:30 pm");
  });

  it("says Running while it runs", () => {
    expect(overtimeTimeRange({ fromAt: "2026-12-04T13:30:00Z", toAt: null }, TZ)).toBe(
      "7:00 pm – Running",
    );
  });
});

describe("overtime CSV", () => {
  const row = {
    membershipId: "m1",
    name: "Asha Rao",
    employeeCode: "E-01",
    approvedMinutes: 150,
    ratePerHour: 120,
    amount: 300,
    pending: 1,
  };

  it("has the agreed columns", () => {
    expect(OVERTIME_CSV_HEADERS).toEqual([
      "Employee",
      "Code",
      "Approved hours",
      "Rate per hour",
      "Amount",
      "Pending",
    ]);
  });

  it("writes one line per person, hours as h:mm", () => {
    expect(overtimeSummaryCsv([row])).toBe(
      "Employee,Code,Approved hours,Rate per hour,Amount,Pending\r\nAsha Rao,E-01,2:30,120,300,1",
    );
  });

  it("is the header alone when there are no rows", () => {
    expect(overtimeSummaryCsv([])).toBe("Employee,Code,Approved hours,Rate per hour,Amount,Pending");
  });

  it("quotes commas, quotes and new lines, and stops formulas", () => {
    const csv = overtimeSummaryCsv([
      { ...row, name: 'Rao, "Asha"\nK', employeeCode: "=HYPERLINK(1)" },
      { ...row, name: "+Ravi", employeeCode: "-7" },
      { ...row, name: "@Meena", employeeCode: null },
    ]);
    const lines = csv.split("\r\n");
    expect(lines[1]).toBe('"Rao, ""Asha""\nK",\'=HYPERLINK(1),2:30,120,300,1');
    expect(csv).toContain("'+Ravi,'-7,");
    expect(csv).toContain("'@Meena,,2:30");
  });

  it("names the file by month", () => {
    expect(overtimeCsvFilename("2026-12")).toBe("overtime-2026-12.csv");
  });
});

import {
  overtimeDayLabel,
  overtimeNeedsAction,
  readOvertimeRequestParam,
} from "@/lib/overtime/screens";

describe("final review I3/I8 helpers", () => {
  it("overtimeNeedsAction: pending, or approved without minutes", () => {
    expect(overtimeNeedsAction({ status: "PENDING", approvedMinutes: null })).toBe(true);
    expect(overtimeNeedsAction({ status: "APPROVED", approvedMinutes: null })).toBe(true);
    expect(overtimeNeedsAction({ status: "APPROVED", approvedMinutes: 60 })).toBe(false);
    expect(overtimeNeedsAction({ status: "REJECTED", approvedMinutes: null })).toBe(false);
  });

  it("readOvertimeRequestParam takes only a request id", () => {
    const id = "6f1c1a5e-0000-4000-8000-000000000001";
    expect(readOvertimeRequestParam(id)).toBe(id);
    expect(readOvertimeRequestParam([id, "x"])).toBe(id);
    expect(readOvertimeRequestParam("1 OR 1=1")).toBeNull();
    expect(readOvertimeRequestParam(undefined)).toBeNull();
  });

  it("overtimeDayLabel reads the stored date as a date", () => {
    expect(overtimeDayLabel("2026-12-04")).toMatch(/^Fri,? 4 Dec$/);
  });
});

import { NOTIFICATION_EVENTS } from "@/lib/settings/constants";

describe("notification settings label (final review minor)", () => {
  it("names the overtime reminder for what it is", () => {
    expect(NOTIFICATION_EVENTS.find((e) => e.key === "overtime_reminder")?.label).toBe("Reminder to start overtime");
  });
});
