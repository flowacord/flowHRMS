const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const RELEASES_ROOT = "/home/ssm-user/flowhrms-releases/releases";
const CURRENT_LINK = "/home/ssm-user/flowhrms-releases/current";
const WORKTREES_ROOT = "/home/ssm-user/flowhrms-builds";

const PRODUCTION_PROCESS = "flowhrms-release-test";
const CANDIDATE_PROCESS = "flowhrms-deploy-candidate";

const PRODUCTION_PORT = "3002";
const CANDIDATE_PORT = "3003";


let previousRelease = null;
let candidateStarted = false;
let productionSwitched = false;
let worktreePath = null;

function run(command, args, options = {}) {
  console.log(`\n> ${command} ${args.join(" ")}`);

  const result = spawnSync(command, args, {
    cwd: options.cwd || ROOT,
    env: options.env || process.env,
    stdio: "inherit"
  });

  if (result.error) throw result.error;

  if (result.status !== 0) {
    throw new Error(`${command} failed with exit code ${result.status}`);
  }
}

function output(command, args, cwd = ROOT) {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8"
  }).trim();
}

function switchRelease(releasePath) {
  const temporaryLink = `${CURRENT_LINK}.${process.pid}.next`;

  fs.rmSync(temporaryLink, { force: true });
  fs.symlinkSync(releasePath, temporaryLink);
  fs.renameSync(temporaryLink, CURRENT_LINK);
}

function deleteCandidate() {
  const result = spawnSync("pm2", ["delete", CANDIDATE_PROCESS], {
    cwd: ROOT,
    env: process.env,
    stdio: "ignore"
  });

  if (result.error) throw result.error;

  // A non-zero exit is acceptable if the candidate does not exist.
  candidateStarted = false;
}

function removeWorktree() {
  if (!worktreePath || !fs.existsSync(worktreePath)) return;

  console.log(`Removing temporary build worktree: ${worktreePath}`);

  run("git", ["worktree", "remove", "--force", worktreePath]);
  run("git", ["worktree", "prune"]);
  worktreePath = null;
}

function checkHealth(port) {
  try {
    for (const route of ["/", "/sign-in"]) {
      execFileSync(
        "curl",
        [
          "--fail",
          "--silent",
          "--show-error",
          "--max-time", "8",
          `http://127.0.0.1:${port}${route}`
        ],
        { stdio: "ignore" }
      );
    }

    return true;
  } catch {
    return false;
  }
}

async function waitForHealth(port, attempts = 30) {
  for (let i = 0; i < attempts; i++) {
    if (checkHealth(port)) return true;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }

  return false;
}

function productionEnvironment() {
  return {
    ...process.env,
    FLOWHRMS_RELEASE_DIR: path.join(CURRENT_LINK, "apps/web"),
    FLOWHRMS_PORT: PRODUCTION_PORT,
    NODE_ENV: "production"
  };
}


function pruneOldReleases(keepCount = 5, dryRun = true) {
  const releasesRoot = fs.realpathSync(RELEASES_ROOT);
  const activeRelease = fs.realpathSync(CURRENT_LINK);
  const previous = previousRelease
    ? fs.realpathSync(previousRelease)
    : null;

  const isInsideReleasesRoot = releasePath =>
    path.dirname(releasePath) === releasesRoot;

  if (!isInsideReleasesRoot(activeRelease)) {
    throw new Error("Active release is outside RELEASES_ROOT.");
  }

  if (previous && !isInsideReleasesRoot(previous)) {
    throw new Error("Previous release is outside RELEASES_ROOT.");
  }

  const validReleases = [];

  for (const entry of fs.readdirSync(RELEASES_ROOT, {
    withFileTypes: true
  })) {
    if (!entry.isDirectory()) continue;
    if (!/^release-[a-f0-9]{7}-\d{17}$/i.test(entry.name)) continue;

    const releasePath = path.join(RELEASES_ROOT, entry.name);

    try {
      const realPath = fs.realpathSync(releasePath);

      if (!isInsideReleasesRoot(realPath)) continue;

      const metadata = JSON.parse(
        fs.readFileSync(path.join(realPath, "release.json"), "utf8")
      );

      if (
        metadata.releaseId !== entry.name ||
        !/^[a-f0-9]{7,40}$/i.test(metadata.commit) ||
        !Number.isFinite(Date.parse(metadata.builtAt))
      ) {
        continue;
      }

      validReleases.push({
        path: realPath,
        builtAt: Date.parse(metadata.builtAt)
      });
    } catch {
      // Invalid or incomplete releases are preserved.
    }
  }

  validReleases.sort((a, b) => b.builtAt - a.builtAt);

  const keep = new Set(
    validReleases.slice(0, keepCount).map(release => release.path)
  );

  keep.add(activeRelease);
  if (previous) keep.add(previous);

  const candidates = validReleases.filter(
    release => !keep.has(release.path)
  );

  console.log(`Retention policy: ${keepCount} newest valid releases.`);
  console.log(`Protected releases: ${keep.size}`);
  console.log(`Cleanup candidates: ${candidates.length}`);

  for (const release of candidates) {
    console.log(
      `${dryRun ? "[DRY RUN] Would remove: " : "[REMOVE] "}${release.path}`
    );

    if (!dryRun) {
      fs.rmSync(release.path, {
        recursive: true,
        force: false
      });
    }
  }
}
async function main() {
  const requestedCommit = process.argv[2];

  if (!requestedCommit || !/^[a-f0-9]{40}$/i.test(requestedCommit)) {
    throw new Error(
      "Usage: node scripts/deploy-production.cjs <full-commit-sha>"
    );
  }

  console.log("Starting FLOWHRMS deployment...");
  console.log(`Requested commit: ${requestedCommit}`);

  // The control repository must remain on main.
  const branch = output("git", ["branch", "--show-current"]);

  if (branch !== "main") {
    throw new Error(`Expected control repository on main; found: ${branch}`);
  }

  // Ignore untracked files, but reject modified tracked files.
  const workingTree = output("git", ["status", "--porcelain"]);

  const modifiedTrackedFiles = workingTree
    .split("\n")
    .filter(Boolean)
    .filter(line => !line.startsWith("??"));

  if (modifiedTrackedFiles.length > 0) {
    throw new Error(
      "Tracked working-tree changes detected. Resolve them before deployment."
    );
  }

  console.log("Fetching latest main branch...");
  run("git", ["fetch", "origin", "main"]);

  const remoteMain = output("git", ["rev-parse", "origin/main"]);

  // Confirm that the requested commit belongs to origin/main.
  try {
    execFileSync(
      "git",
      ["merge-base", "--is-ancestor", requestedCommit, "origin/main"],
      { cwd: ROOT, stdio: "ignore" }
    );
  } catch {
    throw new Error(
      "Requested commit is not contained in origin/main. Deployment rejected."
    );
  }

  const commitType = output("git", [
    "cat-file",
    "-t",
    requestedCommit
  ]);

  if (commitType !== "commit") {
    throw new Error("Requested Git reference is not a commit.");
  }

  console.log(`Verified commit belongs to origin/main (${remoteMain}).`);

  previousRelease = fs.realpathSync(CURRENT_LINK);

  const commitShort = requestedCommit.slice(0, 7);
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, "");
  const releaseId = `release-${commitShort}-${timestamp}`;

  const releasePath = path.join(RELEASES_ROOT, releaseId);

  if (fs.existsSync(releasePath)) {
    throw new Error(`Release already exists: ${releaseId}`);
  }

  fs.mkdirSync(WORKTREES_ROOT, { recursive: true });

  worktreePath = path.join(WORKTREES_ROOT, releaseId);

  if (fs.existsSync(worktreePath)) {
    throw new Error(`Temporary worktree already exists: ${worktreePath}`);
  }

  console.log(`Previous release: ${previousRelease}`);
  console.log(`New release: ${releasePath}`);
  console.log(`Build worktree: ${worktreePath}`);

  // Build from an isolated worktree. ROOT remains on main.
  console.log("Creating isolated Git worktree...");
  run("git", [
    "worktree",
    "add",
    "--detach",
    worktreePath,
    requestedCommit
  ]);

  console.log("Installing dependencies in isolated worktree...");
  run("npm", ["ci"], { cwd: worktreePath });

  console.log("Building new versioned release...");

  run("node", ["scripts/build-production.cjs"], {
    cwd: worktreePath,
    env: {
      ...process.env,
      RELEASE_ID: releaseId
    }
  });

  const serverFile = path.join(releasePath, "apps/web/server.js");
  const staticDir = path.join(releasePath, "apps/web/.next/static");
  const metadataFile = path.join(releasePath, "release.json");

  if (
    !fs.existsSync(serverFile) ||
    !fs.existsSync(staticDir) ||
    !fs.existsSync(metadataFile)
  ) {
    throw new Error("New release is missing required standalone files.");
  }

  const metadata = JSON.parse(
    fs.readFileSync(metadataFile, "utf8")
  );

  if (metadata.commit !== commitShort) {
    throw new Error("Release metadata commit does not match requested commit.");
  }

  console.log("Starting isolated candidate server...");

  // Remove any stale candidate before starting a fresh one.
  deleteCandidate();

  // Mark before starting so failure cleanup also attempts to remove it.
  candidateStarted = true;

  run("pm2", [
    "start",
    path.join(worktreePath, "scripts/start-production.cjs"),
    "--name",
    CANDIDATE_PROCESS,
    "--cwd",
    worktreePath,
    "--time"
  ], {
    env: {
      ...process.env,
      FLOWHRMS_RELEASE_DIR: path.join(releasePath, "apps/web"),
      FLOWHRMS_PORT: CANDIDATE_PORT,
      NODE_ENV: "production"
    }
  });

  if (!(await waitForHealth(CANDIDATE_PORT))) {
    throw new Error("Candidate release failed its health checks.");
  }

  console.log("Candidate health checks passed.");

  console.log("Switching active release...");
  switchRelease(releasePath);
  productionSwitched = true;

  console.log("Restarting production PM2 process...");

  run("pm2", [
    "restart",
    PRODUCTION_PROCESS,
    "--update-env"
  ], {
    env: productionEnvironment()
  });

  if (!(await waitForHealth(PRODUCTION_PORT))) {
    throw new Error("Production health checks failed after activation.");
  }

  console.log("Production health checks passed.");

  deleteCandidate();

  run("pm2", ["save"]);

  // The candidate has stopped, so its temporary worktree can be removed.
  removeWorktree();

  // Cleanup is best-effort: it must never roll back a healthy deployment.
  try {
    pruneOldReleases(5, false);
  } catch (error) {
    console.error("Release cleanup warning:", error.message);
  }

  console.log("\nSUCCESS: FLOWHRMS deployment completed.");
  console.log(`Active release: ${releasePath}`);
  console.log(`Commit: ${requestedCommit}`);
}

async function rollback() {
  console.error("\nDEPLOYMENT FAILED. Starting rollback...");

  if (productionSwitched && previousRelease) {
    try {
      switchRelease(previousRelease);

      run("pm2", [
        "restart",
        PRODUCTION_PROCESS,
        "--update-env"
      ], {
        env: productionEnvironment()
      });

      if (!(await waitForHealth(PRODUCTION_PORT))) {
        throw new Error(
          "Previous production release did not pass rollback health checks."
        );
      }

      run("pm2", ["save"]);

      productionSwitched = false;

      console.log("ROLLBACK SUCCESSFUL.");
      console.log(`Restored release: ${previousRelease}`);
    } catch (error) {
      console.error("CRITICAL: Automatic rollback failed:", error.message);
      console.error(
        "Keep EC2 running and investigate PM2, Nginx, and application logs."
      );
    }
  } else {
    console.log(
      "Production release was not changed. Existing application remains active."
    );
  }

  if (candidateStarted) {
    try {
      deleteCandidate();
    } catch (error) {
      console.error("Could not clean up candidate process:", error.message);
    }
  }

  try {
    removeWorktree();
  } catch (error) {
    console.error("Could not remove temporary worktree:", error.message);
  }
}

(async () => {
  try {
    await main();
  } catch (error) {
    console.error("\nDEPLOYMENT ERROR:", error.message);
    await rollback();
    process.exitCode = 1;
  }
})();