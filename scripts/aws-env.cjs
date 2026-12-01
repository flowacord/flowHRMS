const { execFileSync } = require("child_process");

const REGION = "ap-south-1";

const SECRET_GROUPS = [
  "flowhrms/prod/app",
  "flowhrms/prod/email",
  "flowhrms/prod/cloudinary",
  "flowhrms/prod/mobile"
];

const PARAMETER_PATH = "/flowhrms/prod/config/";

const PARAMETER_MAP = {
  "site-url": "NEXT_PUBLIC_SITE_URL",
  "supabase-url": "NEXT_PUBLIC_SUPABASE_URL",
  "supabase-publishable-key": "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "cloudinary-name": "CLOUDINARY_CLOUD_NAME",
  "cloudinary-public-name": "NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME",
  "google-maps-public-key": "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY",
  "smtp-host": "SMTP_HOST",
  "smtp-port": "SMTP_PORT",
  "smtp-from": "SMTP_FROM",
  "uv-threadpool-size": "UV_THREADPOOL_SIZE"
};

function aws(args) {
  return execFileSync("aws", [...args, "--region", REGION], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 5 * 1024 * 1024
  });
}

function loadAwsEnv() {
  const env = {};

  for (const secretId of SECRET_GROUPS) {
    const output = aws([
      "secretsmanager",
      "get-secret-value",
      "--secret-id",
      secretId,
      "--query",
      "SecretString",
      "--output",
      "text"
    ]);

    const values = JSON.parse(output);

    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== "string" || !value.trim()) {
        throw new Error(`Invalid value in AWS secret group: ${secretId}`);
      }

      if (env[key] !== undefined) {
        throw new Error(`Duplicate environment variable: ${key}`);
      }

      env[key] = value;
    }
  }

  const parameterOutput = aws([
    "ssm",
    "get-parameters-by-path",
    "--path",
    PARAMETER_PATH,
    "--recursive",
    "--with-decryption",
    "--output",
    "json"
  ]);

  const parameters = JSON.parse(parameterOutput).Parameters || [];

  for (const parameter of parameters) {
    const name = parameter.Name.split("/").pop();
    const key = PARAMETER_MAP[name];

    if (!key) {
      throw new Error(`Unexpected AWS parameter: ${name}`);
    }

    if (typeof parameter.Value !== "string" || !parameter.Value.trim()) {
      throw new Error(`Empty AWS parameter: ${name}`);
    }

    env[key] = parameter.Value;
  }

  const required = [
    "DATABASE_URL",
    "DIRECT_URL",
    "SUPABASE_SECRET_KEY",
    "CRON_SECRET",
    "PUSH_CRON_SECRET",
    "SMTP_USER",
    "SMTP_PASSWORD",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
    "GOOGLE_MAPS_SERVER_KEY",
    ...Object.values(PARAMETER_MAP)
  ];

  const missing = required.filter(key => !env[key]);

  if (missing.length) {
    throw new Error(
      `AWS configuration incomplete. Missing: ${missing.join(", ")}`
    );
  }

  return env;
}

module.exports = { loadAwsEnv };
