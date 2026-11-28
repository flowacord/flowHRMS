#!/usr/bin/env node
/**
 * Publish an over-the-air update (docs/md/mobile/OTA-UPDATES.md).
 *
 *   npm run update:production -- "Fix the leave form's date picker"
 *   npm run update:preview    -- "Try the new payslip screen"
 *
 * Phones running a store build of the same app version (runtimeVersion
 * policy "appVersion") download it the next time they open the app.
 *
 * Why a script and not plain `eas update`:
 * - The server address and Supabase project come from eas.json's build
 *   profile, the same values the store build has. A local .env (often a
 *   laptop's dev server) is ignored entirely (EXPO_NO_DOTENV), so an update
 *   can never point everyone's app at the wrong server.
 * - FLOWHRMS_PUBLISHING_UPDATE=1 makes app.config.ts take the maps and push
 *   flags from ota-flags.json instead of keys this computer doesn't have.
 * - It refuses uncommitted changes, and production updates from any branch
 *   but main: what is on phones must be what is in the repository.
 */
import { execSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..");
const [channel, ...words] = process.argv.slice(2);
const message = words.join(" ").trim();

const stop = (why) => {
  console.error(`\nNot published: ${why}\n`);
  process.exit(1);
};

if (!["production", "preview"].includes(channel)) stop('say which channel: "production" or "preview".');
if (!message) stop('add a short description, e.g. npm run update:production -- "Fix the leave form"');

const git = (cmd) => execSync(`git ${cmd}`, { cwd: appDir, encoding: "utf8" }).trim();
if (git("status --porcelain")) stop("there are uncommitted changes. Commit them first; phones must run what is in the repository.");
const branch = git("rev-parse --abbrev-ref HEAD");
if (channel === "production" && branch !== "main") stop(`production updates go out from main only (this is ${branch}).`);

const eas = JSON.parse(readFileSync(join(appDir, "eas.json"), "utf8"));
const profileEnv = eas.build?.[channel]?.env ?? {};
for (const name of ["EXPO_PUBLIC_API_URL", "EXPO_PUBLIC_SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_ANON_KEY"]) {
  if (!profileEnv[name]) stop(`eas.json build.${channel}.env has no ${name}.`);
}

const env = { ...process.env, ...profileEnv, EXPO_NO_DOTENV: "1", FLOWHRMS_PUBLISHING_UPDATE: "1" };
console.log(`Publishing to "${channel}" from ${branch} @ ${git("rev-parse --short HEAD")}`);
console.log(`Server: ${profileEnv.EXPO_PUBLIC_API_URL}`);

const run = spawnSync(
  "npx",
  ["eas-cli", "update", "--channel", channel, "--platform", "all", "--message", message],
  { cwd: appDir, env, stdio: "inherit", shell: process.platform === "win32" },
);
process.exit(run.status ?? 1);
