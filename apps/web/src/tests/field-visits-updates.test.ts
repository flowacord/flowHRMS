import { describe, expect, it } from "vitest";
import { UPDATE_MAX, UPDATES_PER_DAY, updateNoticeText } from "@/lib/field-visits/state";

/**
 * A status update from the field ("stuck in traffic") as the reporting
 * manager reads it: who, what they wrote, when (in the company's time) and
 * where they were.
 */
const base = {
  name: "Rishabh Kumar",
  text: "Stuck in traffic",
  timeZone: "Asia/Kolkata",
  at: new Date("2026-11-03T05:12:00.000Z"), // 10:42 am IST
};

describe("status update notice", () => {
  it("names the person and says where they were", () => {
    expect(updateNoticeText({ ...base, placeName: "Sharma Traders", out: true })).toEqual({
      title: "Update from Rishabh",
      body: "Stuck in traffic — 10:42 am, at Sharma Traders",
    });
  });

  it("says out on a trip between places", () => {
    expect(updateNoticeText({ ...base, placeName: null, out: true }).body).toBe("Stuck in traffic — 10:42 am, out on a trip");
  });

  it("gives just the time at the office", () => {
    expect(updateNoticeText({ ...base, placeName: null, out: false }).body).toBe("Stuck in traffic — 10:42 am");
  });

  it("keeps the title within a notification's 60 characters", () => {
    const long = updateNoticeText({ ...base, name: "A".repeat(80), placeName: null, out: false });
    expect(long.title.length).toBeLessThanOrEqual(60);
  });

  it("keeps updates short and a day's worth bounded", () => {
    expect(UPDATE_MAX).toBe(280);
    expect(UPDATES_PER_DAY).toBe(50);
  });
});
