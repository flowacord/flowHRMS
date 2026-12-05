/**
 * Change one person's locked mobile number — the Flowacord maintenance path.
 *
 * Numbers are locked in the database (trigger users_phone_lock). This is the
 * deliberate way round it for a case the app flow cannot handle: it runs the
 * update inside withMobileChangeAllowance("maintenance:<reason>") and writes
 * an audit event `user.mobile_changed` with actorType PLATFORM.
 *
 * Safety:
 * - Dry run unless --confirm is given.
 * - Refuses a number that is not +91 followed by ten digits starting 6-9.
 * - Refuses a number already used by another user.
 * - Never prints a full number (masked), nor stores one in the audit event:
 *   the event holds masked old/new values and the reason.
 *
 * Usage (npm, not npx — see scripts/tsconfig.json for why):
 *   npm run mobile-maintenance -- --user <id> --phone +91XXXXXXXXXX --reason "why"            (dry run)
 *   npm run mobile-maintenance -- --user <id> --phone +91XXXXXXXXXX --reason "why" --confirm
 */
import { config as loadEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { maskMobile } from "@flowhrms/validation";
import { PrismaClient } from "../src/generated/prisma/client";
import { PHONE_FORMAT_PATTERN } from "../src/lib/users/mobile-rules";
import { withMobileChangeAllowance } from "../src/lib/users/mobile-lock";

loadEnv({ path: [".env.local", ".env"], quiet: true });

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(`--${flag}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const userId = arg("user");
const phone = arg("phone");
const reason = arg("reason")?.trim();
const confirm = process.argv.includes("--confirm");

if (!userId || !phone || !reason) {
  console.error('Required: --user <id> --phone <+91…> --reason "<text>"   (add --confirm to apply)');
  process.exit(1);
}
if (!new RegExp(PHONE_FORMAT_PATTERN).test(phone)) {
  console.error("Refused: the number must be +91 followed by ten digits starting 6, 7, 8 or 9.");
  process.exit(1);
}

const db = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL!,
  }),
});

async function main() {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) throw new Error(`No user with id ${userId}.`);
  if (user.phone === phone) throw new Error("That is already this user's number.");

  const clash = await db.user.findUnique({ where: { phone }, select: { id: true } });
  if (clash) throw new Error("Refused: that number already belongs to another user.");

  const from = user.phone ? maskMobile(user.phone) : "(none)";
  const to = maskMobile(phone);
  console.log(`User: ${user.displayName}  (${user.id})`);
  console.log(`Change: ${from}  ->  ${to}`);
  console.log(`Reason: ${reason}`);

  if (!confirm) {
    console.log("\nDry run — nothing changed. Add --confirm to apply.");
    return;
  }

  await db.$transaction(async (tx) => {
    await withMobileChangeAllowance(tx, `maintenance:${reason}`, () =>
      tx.user.update({ where: { id: user.id }, data: { phone } }),
    );
    await tx.auditEvent.create({
      data: {
        tenantId: null,
        actorUserId: null,
        actorType: "PLATFORM",
        action: "user.mobile_changed",
        entityType: "user",
        entityId: user.id,
        reason,
        before: { phone: from },
        after: { phone: to },
        metadata: { via: "mobile-maintenance" },
      },
    });
  });
  console.log("\nDone. The number was changed and the audit event recorded.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
