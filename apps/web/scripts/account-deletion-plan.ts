/**
 * DRY RUN of an account deletion: what deleting one person's FlowHRMS account
 * would do to each kind of their data. READ-ONLY — it changes nothing, and
 * has no mode that does.
 *
 * Everything is read inside one READ ONLY database transaction, so even a
 * mistake here cannot write. It prints:
 *   - STOP conditions (only owner of a company, platform admin);
 *   - every table and file, grouped by what happens to it
 *     (DELETE / ANONYMISE / EMPLOYER decides / KEEP) and why;
 *   - the Supabase Auth sign-in;
 *   - each promise on /delete-account and whether the plan keeps it.
 *
 * The treatments are src/lib/privacy/deletion-plan.ts; the steps that carry
 * them out are docs/md/ACCOUNT-DELETION-RUNBOOK.md §4. Review this output
 * (and the employer's answer, §4a) before running any step.
 *
 * Usage (from apps/web, with the database settings loaded):
 *   npx tsx --tsconfig scripts/tsconfig.json scripts/account-deletion-plan.ts --email person@example.com
 *   npx tsx --tsconfig scripts/tsconfig.json scripts/account-deletion-plan.ts --user-id <uuid>
 *   add --json for machine-readable output
 *
 * Prints names of companies and tables, counts, storage paths and ids — no
 * email addresses, phone numbers or file contents.
 */
import { config as loadEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { buildDeletionPlan } from "../src/lib/privacy/deletion-plan";
import { readPersonSnapshot } from "../src/lib/privacy/snapshot";

loadEnv({ path: [".env.local", ".env"], quiet: true });

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(`--${flag}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const email = arg("email")?.trim().toLowerCase();
const userId = arg("user-id")?.trim();
const asJson = process.argv.includes("--json");
if (!email && !userId) {
  console.error("Required: --email <address> or --user-id <uuid>");
  process.exit(1);
}

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL! }),
});

async function main() {
  const snap = await db.$transaction(async (tx) => {
    // Nothing below can write, whatever it does.
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    return readPersonSnapshot(tx, userId ? { userId } : { email: email! });
  });
  const plan = buildDeletionPlan(snap);
  // Cloudinary links can only be recognised as ours with the cloud name (it
  // is public — it is in every link — but must be in this environment).
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  if (!cloudName && plan.files.some((f) => /^https?:\/\//.test(f.path))) {
    plan.warnings.push(
      "CLOUDINARY_CLOUD_NAME is not set here, so no Cloudinary link could be verified: all are CHECK. Set it and run again.",
    );
  }

  if (asJson) {
    console.log(JSON.stringify({ user: snap.user, ...plan }, null, 2));
    return;
  }

  const line = (s = "") => console.log(s);
  line(`DRY RUN — nothing has been changed. Account deletion plan for login ${snap.user.id}`);
  line(`Name on record: ${snap.user.displayName} · status ${snap.user.status}`);
  line(`Companies: ${snap.memberships.map((m) => `${m.tenantName} (${m.roleKey}, ${m.status})`).join("; ") || "none"}`);

  if (plan.stops.length) {
    line("\nSTOP — do not carry this out yet:");
    for (const s of plan.stops) line(`  ✗ ${s}`);
  }
  if (plan.warnings.length) {
    line("\nCheck:");
    for (const w of plan.warnings) line(`  ! ${w}`);
  }

  for (const t of ["DELETE", "ANONYMISE", "EMPLOYER", "KEEP"] as const) {
    const rows = plan.items.filter((i) => i.treatment === t);
    if (!rows.length) continue;
    line(`\n${t}`);
    for (const r of rows) {
      line(`  ${String(r.count).padStart(6)}  ${r.what}${r.company ? `  [${r.company}]` : ""}`);
      line(`          ${r.why}`);
    }
  }

  line(`\nFILES (${plan.files.length})`);
  for (const f of plan.files) {
    const where = f.path.startsWith("http") ? "Cloudinary" : `Storage ${f.bucket}`;
    line(`  ${f.treatment.padEnd(9)} ${f.kind.padEnd(13)} ${where}: ${f.path}  [${f.company}]`);
  }

  line(`\nSIGN-IN (Supabase Auth): ${plan.signIn.treatment} ${plan.signIn.authUserId ?? "(none linked)"}` +
    `${plan.signIn.authUserId ? (plan.signIn.exists ? " — exists" : " — already gone") : ""}`);
  line(`  ${plan.signIn.why}`);

  line("\nPUBLISHED PROMISES (/delete-account)");
  for (const p of plan.promises) line(`  ${p.kept ? "✓" : "✗"} ${p.promise}\n      → ${p.plan}`);
}

main()
  .catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`ERROR: ${message.replace(/postgres(ql)?:\/\/\S*/gi, "[redacted]")}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
