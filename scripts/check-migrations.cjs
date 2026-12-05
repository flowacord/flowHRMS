/**
 * Deploy guard: stop a production build when the live database is missing a
 * migration that this commit ships.
 *
 * Why: the AWS deploy builds and switches the app, but never changes the
 * database (migrations are applied by hand, with the owner's OK). On
 * 05-12-2026 PR #11 went live before its migration, and every screen that
 * used the new tables failed until the migration was applied. With this
 * guard such a deploy fails at build time instead, and the running release
 * stays in place.
 *
 * Only "not yet applied" migrations block. A database that is AHEAD of this
 * commit (rolling back to an older release) is fine, and so is a check that
 * cannot run at all (it warns): the guard must never be the reason a good
 * release can't ship.
 *
 * Order for a release with a migration: apply it to live first, then merge.
 * If a deploy was blocked: apply the migration, then re-run the
 * "FLOWHRMS Production Deployment" workflow (Run workflow, confirm).
 */
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const MIGRATION_NAME = /^\d{14}_[A-Za-z0-9_]+$/;

/**
 * The migration names `prisma migrate status` lists as not yet applied.
 * An empty list means nothing is missing (or the output had no such list).
 */
function pendingFromStatus(output) {
  const lines = String(output).split(/\r?\n/).map((line) => line.trim());
  const pending = [];
  let inList = false;
  for (const line of lines) {
    if (/have not yet been applied/i.test(line)) {
      inList = true;
      continue;
    }
    if (!inList) continue;
    if (MIGRATION_NAME.test(line)) pending.push(line);
    else if (line === "" && pending.length) inList = false;
    else if (line !== "") inList = false;
  }
  return [...new Set(pending)];
}

/**
 * Runs `prisma migrate status` against the database in `env` (DIRECT_URL,
 * falling back to DATABASE_URL). Returns { ok: true } or
 * { ok: false, pending: [...] }; a check that cannot run returns
 * { ok: true, warning }. Never prints a connection string.
 */
function checkMigrations(env) {
  const url = env.DIRECT_URL || env.DATABASE_URL;
  if (!url) return { ok: true, warning: "no DIRECT_URL or DATABASE_URL, migration check skipped" };

  const run = spawnSync("npx", ["prisma", "migrate", "status"], {
    cwd: ROOT,
    env: { ...env, DIRECT_URL: url },
    encoding: "utf8",
    timeout: 120000,
    shell: process.platform === "win32",
  });
  if (run.error) return { ok: true, warning: `migration check could not run (${run.error.code || "error"})` };

  const pending = pendingFromStatus(`${run.stdout}\n${run.stderr}`);
  if (pending.length) return { ok: false, pending };
  if (run.status !== 0 && !/up to date/i.test(run.stdout)) {
    return { ok: true, warning: `migration check exited with code ${run.status}, not blocking` };
  }
  return { ok: true };
}

module.exports = { pendingFromStatus, checkMigrations };
