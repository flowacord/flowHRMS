/**
 * Read-only check to run BEFORE applying the mobile_identity migration.
 *
 * The migration adds two CHECK constraints to users, and Postgres refuses to
 * add a constraint that existing rows break. This lists the rows that would:
 *
 * - users_phone_format:   a number, when present, must match
 *                         ^\+91[6-9][0-9]{9}$
 * - users_phone_required: a number is required, except for a support
 *                         identity (supportOfUserId set) or a DELETED user
 *
 * It prints the count and the user ids only, never a number, and changes
 * nothing. Exit code 1 when anything is found (fix each with
 * mobile-maintenance, or clear/repair the row), 0 when the migration is safe.
 *
 * Usage (npm, not npx — see scripts/tsconfig.json for why):
 *   npm run mobile-precheck
 */
import { config as loadEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { PHONE_FORMAT_PATTERN } from "../src/lib/users/mobile-rules";

loadEnv({ path: [".env.local", ".env"], quiet: true });

const db = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL!,
  }),
});

async function main() {
  const badFormat = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM users
    WHERE NOT (phone IS NULL OR phone ~ ${PHONE_FORMAT_PATTERN})
    ORDER BY id`;
  const missing = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM users
    WHERE NOT (phone IS NOT NULL OR "supportOfUserId" IS NOT NULL OR status = 'DELETED')
    ORDER BY id`;

  console.log(`users_phone_format would fail for ${badFormat.length} user(s).`);
  for (const r of badFormat) console.log(`  ${r.id}`);
  console.log(`users_phone_required would fail for ${missing.length} user(s).`);
  for (const r of missing) console.log(`  ${r.id}`);

  if (badFormat.length + missing.length > 0) {
    console.log("Fix these before applying the migration.");
    process.exitCode = 1;
  } else {
    console.log("Nothing found. The migration's checks will pass.");
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
