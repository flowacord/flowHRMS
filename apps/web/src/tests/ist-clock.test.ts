import { describe, expect, it } from "vitest";
import {
  formatClockTime,
  lateMinutes,
  minutesInTimezone,
  workDateInTimezone,
} from "@/lib/attendance/policy";

/**
 * The live server runs on UTC; every company is on India Standard Time.
 * The app's check-in once read the server's clock, so a check-in at
 * 8:19 pm IST showed as 2:49 pm and was 319 minutes late instead of 649.
 * These are the helpers the app's routes (api/v1/*) now share with the web.
 */
const IST = "Asia/Kolkata";
const shift = { startMinutes: 9 * 60 + 30, endMinutes: 18 * 60 + 30, graceMinutes: 15 };

describe("times on the company's clock, whatever the server's", () => {
  const at = new Date("2026-11-02T14:49:00.000Z"); // 8:19 pm IST

  it("shows the IST time, not the UTC one", () => {
    expect(formatClockTime(at, IST).toLowerCase()).toBe("8:19 pm");
  });

  it("counts lateness from the shift start in IST", () => {
    expect(lateMinutes(minutesInTimezone(at, IST), shift)).toBe(649);
  });

  it("files a check-in just after midnight IST under the new day", () => {
    const earlyMorning = new Date("2026-11-02T19:00:00.000Z"); // 12:30 am IST, 3 Nov
    expect(workDateInTimezone(earlyMorning, IST).toISOString().slice(0, 10)).toBe("2026-11-03");
  });
});
