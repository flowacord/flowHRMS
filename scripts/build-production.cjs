const fs = require("fs");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");
const { loadAwsEnv } = require("./aws-env.cjs");
const { checkMigrations } = require("./check-migrations.cjs");

const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "apps/web");
const STANDALONE_DIR = path.join(WEB_DIR, ".next/standalone");
const APP_OUTPUT_DIR = path.join(STANDALONE_DIR, "apps/web");

const RELEASES_ROOT = "/home/ssm-user/flowhrms-releases/releases";

function runGit(args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8"
  }).trim();
}

try {
  console.log("Loading production configuration from AWS...");
  const awsEnv = loadAwsEnv();

  // Refuse to build a commit whose migrations the live database lacks
  // (see check-migrations.cjs). The current release keeps running.
  console.log("Checking the database has every migration this commit needs...");
  const migrations = checkMigrations({ ...process.env, ...awsEnv });
  if (!migrations.ok) {
    throw new Error(
      `the live database is missing migration(s): ${migrations.pending.join(", ")}. ` +
        "Apply them to live first (npx prisma migrate deploy, with the owner's OK), " +
        "then re-run the FLOWHRMS Production Deployment workflow."
    );
  }
  if (migrations.warning) console.warn(`WARNING: ${migrations.warning}`);
  else console.log("Database migrations: up to date.");

  const commit = runGit(["rev-parse", "--short", "HEAD"]);
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, "");
  const releaseId =
    process.env.RELEASE_ID || `release-${commit}-${timestamp}`;

  if (!/^release-[a-zA-Z0-9._-]+$/.test(releaseId)) {
    throw new Error("Invalid RELEASE_ID format");
  }

  const releasePath = path.join(RELEASES_ROOT, releaseId);
  const stagingPath = path.join(
    RELEASES_ROOT,
    `.staging-${releaseId}-${process.pid}`
  );

  if (fs.existsSync(releasePath)) {
    throw new Error(`Release already exists: ${releaseId}`);
  }

  const env = {
    ...process.env,
    ...awsEnv,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS: "--max-old-space-size=1280"
  };

  console.log(`Building commit ${commit}...`);

  const build = spawnSync(
    "npm",
    ["run", "build", "--workspace=@flowhrms/web"],
    {
      cwd: ROOT,
      env,
      stdio: "inherit"
    }
  );

  if (build.error) throw build.error;

  if (build.status !== 0) {
    throw new Error(`Next.js build failed with exit code ${build.status}`);
  }

  const serverPath = path.join(APP_OUTPUT_DIR, "server.js");

  if (!fs.existsSync(serverPath)) {
    throw new Error("Standalone server.js not found");
  }

  const staticSource = path.join(WEB_DIR, ".next/static");
  const staticDestination = path.join(APP_OUTPUT_DIR, ".next/static");

  if (!fs.existsSync(staticSource)) {
    throw new Error("Next.js static assets not found");
  }

  fs.mkdirSync(path.dirname(staticDestination), { recursive: true });
  fs.cpSync(staticSource, staticDestination, { recursive: true });

  const publicSource = path.join(WEB_DIR, "public");

  if (fs.existsSync(publicSource)) {
    fs.cpSync(publicSource, path.join(APP_OUTPUT_DIR, "public"), {
      recursive: true
    });
  }

  fs.mkdirSync(RELEASES_ROOT, { recursive: true });
  fs.rmSync(stagingPath, { recursive: true, force: true });

  try {
    fs.cpSync(STANDALONE_DIR, stagingPath, { recursive: true });

    const stagedServer = path.join(stagingPath, "apps/web/server.js");

    if (!fs.existsSync(stagedServer)) {
      throw new Error("Staged release is missing server.js");
    }

    fs.writeFileSync(
      path.join(stagingPath, "release.json"),
      JSON.stringify(
        {
          releaseId,
          commit,
          builtAt: new Date().toISOString()
        },
        null,
        2
      ) + "\n"
    );

    fs.renameSync(stagingPath, releasePath);
  } catch (error) {
    fs.rmSync(stagingPath, { recursive: true, force: true });
    throw error;
  }

  console.log("SUCCESS: Versioned production release prepared.");
  console.log(`Release ID: ${releaseId}`);
  console.log(`Release path: ${releasePath}`);
  console.log("The current production symlink was not changed.");
} catch (error) {
  console.error("BUILD FAILED:", error.message);
  process.exit(1);
}
