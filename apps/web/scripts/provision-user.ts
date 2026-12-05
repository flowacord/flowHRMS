/**
 * Dev utility: provision a login for the demo tenant.
 * Creates (or updates) a User row and an ACTIVE membership so a Supabase
 * auth account with the same email can sign in (accounts link by verified
 * email on first sign-in — see SECURITY-NOTES.md).
 *
 * Usage: npx tsx scripts/provision-user.ts <email> [roleKey] [displayName] [--mobile=+91XXXXXXXXXX]
 *   --mobile is needed only when the user does not exist yet (users.phone is
 *   required by the database). An existing user keeps their number: the
 *   users_phone_lock trigger refuses changes outside the audited flow.
 *   roleKey: OWNER | SUPER_ADMIN | ADMIN | HR | MANAGER | TEAM_LEADER |
 *            EMPLOYEE | VIEWER   (default OWNER)
 */
import { config as loadEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

loadEnv({ path: [".env.local", ".env"], quiet: true });

const rawArgs = process.argv.slice(2);
const mobileArg = rawArgs.find((a) => a.startsWith("--mobile="));
const mobile = mobileArg?.slice("--mobile=".length);
const [email, roleKey = "OWNER", ...nameParts] = rawArgs.filter((a) => !a.startsWith("--mobile="));
if (!email || !email.includes("@")) {
  console.error(
    "Usage: npx tsx scripts/provision-user.ts <email> [roleKey] [displayName] [--mobile=+91XXXXXXXXXX]",
  );
  process.exit(1);
}
const displayName = nameParts.join(" ") || email.split("@")[0];

const db = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL!,
  }),
});

async function main() {
  const tenant = await db.tenant.findUniqueOrThrow({
    where: { slug: "demo-co" },
  });
  const role = await db.role.findUniqueOrThrow({
    where: { tenantId_key: { tenantId: tenant.id, key: roleKey } },
  });

  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!existing && !/^\+91[6-9][0-9]{9}$/.test(mobile ?? "")) {
    console.error("New user: pass --mobile=+91XXXXXXXXXX (10 digits starting 6-9).");
    process.exit(1);
  }
  const user = await db.user.upsert({
    where: { email },
    // update never sets phone: the users_phone_lock trigger refuses it.
    update: { displayName, status: "ACTIVE" },
    create: { email, displayName, phone: mobile },
  });

  await db.tenantMembership.upsert({
    where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
    update: { roleId: role.id, status: "ACTIVE" },
    create: { tenantId: tenant.id, userId: user.id, roleId: role.id },
  });

  await db.auditEvent.create({
    data: {
      tenantId: tenant.id,
      actorType: "SYSTEM",
      action: "membership.provisioned",
      entityType: "user",
      entityId: user.id,
      metadata: { email, role: roleKey, via: "scripts/provision-user.ts" },
    },
  });

  console.log(
    `Provisioned ${email} as ${role.name} in "${tenant.name}". ` +
      `Sign in with a Supabase auth account using the same email.`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
