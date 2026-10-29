/**
 * Delete FlowHRMS backups older than the retention period (30 days).
 *
 *   npm run backup-prune --workspace=@flowhrms/web             (dry run: lists, deletes nothing)
 *   npm run backup-prune --workspace=@flowhrms/web -- --confirm
 *
 * Run it after the weekly backup and rehearsal (OPERATIONS.md, "Backup and
 * restore"). The newest two backups are always kept, whatever their age.
 *
 * Options: --dir <folder> instead of BACKUP_DIR; --days <n> (default 30).
 *
 * Deleting from the Google Drive for desktop folder moves the file to
 * Google Drive's Bin, where Google keeps it for up to 30 more days. The
 * retention promise is only kept once the Bin is emptied of these files
 * too — the script says so at the end. It never touches the database or
 * the platform_backups history.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: [".env.local", ".env"], quiet: true });

import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { BACKUP_RETENTION_DAYS, planBackupRetention } from "../src/lib/platform/backup-retention";
import { arg, backupDir, flag, megabytes } from "./backup-shared";

function main() {
  const dir = (arg("dir") ?? backupDir()).replace(/\\/g, "/");
  const days = Number(arg("days") ?? BACKUP_RETENTION_DAYS);
  const confirm = flag("confirm");
  if (!existsSync(dir)) throw new Error(`No backup folder at ${dir}. Is Google Drive for desktop running and signed in?`);

  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".fhbk"))
    .map((name) => {
      const stat = statSync(path.join(dir, name));
      return { name, modifiedAt: stat.mtime, bytes: stat.size };
    });
  const plan = planBackupRetention(files, new Date(), { days });

  console.log(`Backups in ${dir}: ${files.length}. Retention: ${days} days, newest kept regardless.`);
  for (const f of plan.keep) console.log(`  keep    ${f.name}`);
  for (const f of plan.remove) {
    const bytes = files.find((x) => x.name === f.name)?.bytes ?? 0;
    console.log(`  ${confirm ? "delete" : "would delete"}  ${f.name} (${megabytes(bytes)})`);
  }

  if (plan.remove.length === 0) {
    console.log("Nothing is past the retention period.");
    return;
  }
  if (!confirm) {
    console.log("\nDry run — nothing deleted. Run again with --confirm to delete the files listed.");
    return;
  }
  for (const f of plan.remove) rmSync(path.join(dir, f.name));
  console.log(
    `\nDeleted ${plan.remove.length} backup(s). Now empty them from Google Drive's Bin` +
      " (drive.google.com → Bin), or Google keeps them for up to 30 more days.",
  );
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
