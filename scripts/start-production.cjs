const path = require("path");
const fs = require("fs");
const { loadAwsEnv } = require("./aws-env.cjs");

try {
  console.log("Loading production configuration from AWS...");

  Object.assign(process.env, loadAwsEnv());

  process.env.NODE_ENV = "production";
  process.env.PORT = process.env.FLOWHRMS_PORT || "3002";
  process.env.HOSTNAME = "127.0.0.1";

  const releaseDir =
    process.env.FLOWHRMS_RELEASE_DIR ||
    "/home/ssm-user/flowhrms-releases/current/apps/web";

  const serverPath = path.join(releaseDir, "server.js");

  if (!fs.existsSync(serverPath)) {
    throw new Error(`Production server not found: ${serverPath}`);
  }

  process.chdir(releaseDir);

  console.log(`Starting release: ${fs.realpathSync(releaseDir)}`);
  console.log(`Starting Next.js on port ${process.env.PORT}...`);

  require(serverPath);
} catch (error) {
  console.error("Production startup failed:", error.message);
  process.exit(1);
}
