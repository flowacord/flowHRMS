import { describe, expect, it } from "vitest";
import { backupTakenAt, planBackupRetention, type BackupFile } from "@/lib/platform/backup-retention";

/** A backup named for an India-time moment in 2026, as scripts/backup.ts names it. */
const backup = (month: number, day: number, hhmm = "2115"): BackupFile => ({
  name: `flowhrms-backup-2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}-${hhmm}.fhbk`,
  modifiedAt: new Date("2026-10-28T00:00:00Z"),
});
const now = new Date("2026-10-28T06:30:00Z"); // 12:00 IST

describe("backup retention", () => {
  it("reads when a backup was taken from its India-time name", () => {
    expect(backupTakenAt("flowhrms-backup-2026-09-30-2115.fhbk")?.toISOString()).toBe("2026-09-30T15:45:00.000Z");
    expect(backupTakenAt("notes.txt")).toBeNull();
    expect(backupTakenAt("flowhrms-backup-2026-09-30.fhbk")).toBeNull();
  });

  it("removes weekly backups older than 30 days and keeps the rest", () => {
    // 30 days before 28 Oct 12:00 IST is 28 Sept 12:00 IST.
    const files = [backup(10, 26), backup(10, 19), backup(10, 12), backup(9, 28, "2115"), backup(9, 28, "0900"), backup(9, 21)];
    const plan = planBackupRetention(files, now);
    expect(plan.keep.map((f) => f.name)).toEqual([
      "flowhrms-backup-2026-10-26-2115.fhbk",
      "flowhrms-backup-2026-10-19-2115.fhbk",
      "flowhrms-backup-2026-10-12-2115.fhbk",
      "flowhrms-backup-2026-09-28-2115.fhbk",
    ]);
    expect(plan.remove.map((f) => f.name)).toEqual([
      "flowhrms-backup-2026-09-28-0900.fhbk",
      "flowhrms-backup-2026-09-21-2115.fhbk",
    ]);
  });

  it("never leaves fewer than the newest two, however old they are", () => {
    const files = [backup(6, 1), backup(5, 1), backup(4, 1)];
    const plan = planBackupRetention(files, now);
    expect(plan.keep.map((f) => f.name)).toEqual([
      "flowhrms-backup-2026-06-01-2115.fhbk",
      "flowhrms-backup-2026-05-01-2115.fhbk",
    ]);
    expect(plan.remove).toHaveLength(1);
  });

  it("ignores anything that is not a backup file", () => {
    const plan = planBackupRetention([{ name: "desktop.ini", modifiedAt: new Date(0) }, backup(1, 1)], now);
    expect(plan.keep.map((f) => f.name)).toEqual(["flowhrms-backup-2026-01-01-2115.fhbk"]);
    expect(plan.remove).toHaveLength(0);
  });

  it("refuses settings that could delete every backup", () => {
    expect(() => planBackupRetention([], now, { keepAtLeast: 0 })).toThrow();
    expect(() => planBackupRetention([], now, { days: 0 })).toThrow();
  });
});
