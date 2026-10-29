/**
 * Which backup files are past the retention period (scripts/backup-prune.ts).
 * Pure, so the rule is tested without touching a real backup folder.
 *
 * The rule: a backup older than `days` is due for deletion, except that the
 * newest `keepAtLeast` backups are always kept, whatever their age — so a
 * missed week of backups can never leave FlowHRMS with none at all.
 *
 * A backup's age comes from the India-time stamp in its name
 * (flowhrms-backup-2026-09-30-2115.fhbk, scripts/backup.ts), which survives
 * copying and syncing; the file's modified time is only the fallback.
 */

export const BACKUP_RETENTION_DAYS = 30;
export const BACKUP_KEEP_AT_LEAST = 2;

const NAME = /^flowhrms-backup-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})\.fhbk$/;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export interface BackupFile {
  name: string;
  /** File modified time, used only when the name carries no stamp. */
  modifiedAt: Date;
}

export interface RetentionPlan {
  keep: Array<BackupFile & { takenAt: Date }>;
  remove: Array<BackupFile & { takenAt: Date }>;
}

/** When the backup was taken, from its name; null if the name isn't ours. */
export function backupTakenAt(name: string): Date | null {
  const m = NAME.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const utc = Date.UTC(y, mo - 1, d, h, mi) - IST_OFFSET_MS;
  const at = new Date(utc);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function planBackupRetention(
  files: BackupFile[],
  now: Date,
  { days = BACKUP_RETENTION_DAYS, keepAtLeast = BACKUP_KEEP_AT_LEAST }: { days?: number; keepAtLeast?: number } = {},
): RetentionPlan {
  if (!Number.isFinite(days) || days < 1) throw new Error("Retention must be at least one day.");
  if (!Number.isInteger(keepAtLeast) || keepAtLeast < 1) throw new Error("Always keep at least one backup.");

  const cutoff = now.getTime() - days * 24 * 60 * 60 * 1000;
  const dated = files
    .filter((f) => f.name.endsWith(".fhbk"))
    .map((f) => ({ ...f, takenAt: backupTakenAt(f.name) ?? f.modifiedAt }))
    .sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime());

  const keep: RetentionPlan["keep"] = [];
  const remove: RetentionPlan["remove"] = [];
  dated.forEach((f, i) => {
    if (i < keepAtLeast || f.takenAt.getTime() >= cutoff) keep.push(f);
    else remove.push(f);
  });
  return { keep, remove };
}
