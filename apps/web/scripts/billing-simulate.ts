/**
 * Billing simulator: put a demo company into any subscription state, and
 * rehearse a whole Razorpay payment — so the website and the app can be
 * checked against each state without taking real money.
 *
 * Usage (from apps/web):
 *   npm run billing-simulate -- --tenant demo-co --show
 *   npm run billing-simulate -- --tenant demo-co --state trial --days 14            (dry run)
 *   npm run billing-simulate -- --tenant demo-co --state trial --days 14 --confirm
 *   npm run billing-simulate -- --tenant demo-co --state <state> [--days N] [--plan core] [--cycle MONTHLY|ANNUAL] --confirm
 *   npm run billing-simulate -- --tenant demo-co --flow
 *
 * States (the same ones the app reads from GET /api/v1/billing):
 *   internal       full access, nothing to renew (how demo companies start)
 *   trial          a trial with --days left (default 14)
 *   trial-ended    the trial ended --days ago (default 1): paused
 *   paid           on --plan for --days more (default 30)
 *   grace          the paid period ended --days ago (default 2), within the 7-day grace
 *   lapsed         the paid period ended --days ago (default 8): paused
 *
 * --flow runs the payment path the way Razorpay drives it, using the
 * Razorpay stand-in (src/lib/billing/mock-razorpay.ts) and the real
 * checkout and settlement code: checkout twice → pay → settle twice →
 * checkout again → a second paid order. It runs inside a transaction that
 * is ALWAYS rolled back, so it writes nothing and uses up no invoice number.
 *
 * Safe by construction:
 * - only demo-co and sunrise-traders-sample, never a customer;
 * - refuses a company that has any real (non-simulated) payment;
 * - --state changes only the company's plan flags (plan, trialEndsAt,
 *   paidUntil, billing plan and cycle), never payments or invoices —
 *   issued invoices can never be deleted, so none is ever made for real;
 * - a dry run unless --confirm; every confirmed change is in the audit log
 *   as billing.simulated_state, with the state before it;
 * - --state internal puts a demo company back as it started.
 */
import { config as loadEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { issueInvoiceTx } from "../src/lib/billing/activate";
import { openCheckoutOrderTx } from "../src/lib/billing/checkout";
import { isMockId, MockRazorpay } from "../src/lib/billing/mock-razorpay";
import { quote } from "../src/lib/billing/pricing";
import { normaliseSeller } from "../src/lib/billing/seller";
import { subscriptionStatus } from "../src/lib/billing/subscription-status";

loadEnv({ path: [".env.local", ".env"], quiet: true });

/** The only companies this script will touch. */
const ALLOWED_SLUGS = ["demo-co", "sunrise-traders-sample"] as const;
const STATES = ["internal", "trial", "trial-ended", "paid", "grace", "lapsed"] as const;
type SimState = (typeof STATES)[number];
const DAY = 24 * 60 * 60 * 1000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
function fail(message: string): never {
  console.error(`✖ ${message}`);
  process.exit(1);
}

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL! }),
});

type Db = typeof db;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

async function readStatus(client: Db | Tx, tenantId: string) {
  const tenant = await client.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { plan: true, trialEndsAt: true, paidUntil: true, billingCycle: true, billingPlan: { select: { key: true, name: true } } },
  });
  const lastPayment = await client.billingPayment.findFirst({
    where: { tenantId },
    orderBy: { updatedAt: "desc" },
    select: { status: true, planName: true, totalPaise: true, invoiceNumber: true, paidAt: true, failureReason: true },
  });
  return subscriptionStatus({ tenant, lastPayment, canManageBilling: true, now: new Date() });
}

function describe(s: Awaited<ReturnType<typeof readStatus>>): string {
  const bits = [`state=${s.state}`, `paused=${s.paused}`];
  if (s.plan) bits.push(`plan=${s.plan.key}/${s.cycle}`);
  if (s.trialEndsAt) bits.push(`trialEndsAt=${s.trialEndsAt}`);
  if (s.paidUntil) bits.push(`paidUntil=${s.paidUntil}`);
  if (s.pausesAt) bits.push(`pausesAt=${s.pausesAt}`);
  if (s.daysLeft !== null) bits.push(`daysLeft=${s.daysLeft}`);
  return bits.join("  ");
}

async function planFlags(state: SimState, days: number | undefined, planKey: string, cycle: "MONTHLY" | "ANNUAL") {
  const now = Date.now();
  const at = (d: number) => new Date(now + d * DAY);
  const needsPlan = state === "paid" || state === "grace" || state === "lapsed";
  const plan = needsPlan ? await db.billingPlan.findUnique({ where: { key: planKey } }) : null;
  if (needsPlan && !plan) fail(`No billing plan with key "${planKey}".`);
  const base = { trialEndsAt: null as Date | null, paidUntil: null as Date | null, billingPlanId: null as string | null, billingCycle: null as typeof cycle | null };
  switch (state) {
    case "internal":
      return { plan: "INTERNAL" as const, ...base };
    case "trial":
      return { plan: "TRIAL" as const, ...base, trialEndsAt: at(days ?? 14) };
    case "trial-ended":
      return { plan: "TRIAL" as const, ...base, trialEndsAt: at(-(days ?? 1)) };
    case "paid":
      return { plan: "PAID" as const, ...base, paidUntil: at(days ?? 30), billingPlanId: plan!.id, billingCycle: cycle };
    case "grace":
      return { plan: "PAID" as const, ...base, paidUntil: at(-(days ?? 2)), billingPlanId: plan!.id, billingCycle: cycle };
    case "lapsed":
      return { plan: "PAID" as const, ...base, paidUntil: at(-(days ?? 8)), billingPlanId: plan!.id, billingCycle: cycle };
  }
}

class Rollback extends Error {}

/** The Razorpay payment path, end to end, in a transaction that is always undone. */
async function rehearseFlow(tenant: { id: string; name: string; slug: string }, planKey: string) {
  const steps: string[] = [];
  const step = (label: string, outcome: unknown) => steps.push(`  ${label.padEnd(44)} → ${typeof outcome === "string" ? outcome : JSON.stringify(outcome)}`);
  try {
    await db.$transaction(
      async (tx) => {
        const rz = new MockRazorpay();
        const plan = await tx.billingPlan.findUnique({ where: { key: planKey } });
        if (!plan) fail(`No billing plan with key "${planKey}".`);
        const owner = await tx.tenantMembership.findFirst({ where: { tenantId: tenant.id }, select: { userId: true } });
        if (!owner) fail("The company has no members to act as the buyer.");
        const buyer = { name: tenant.name, gstin: "", address: "Simulated address", city: "Jaipur", state: "Rajasthan", pincode: "302001", email: "" };
        const q = quote({ plan, cycle: "MONTHLY", employees: 10, sellerState: "Rajasthan", buyerState: "Rajasthan" });
        const seller = normaliseSeller({ legalName: "Flowacord (simulated)", gstin: "08AAPFU0939F1ZV", address: "Simulated", state: "Rajasthan" });
        const open = (b: typeof buyer) =>
          openCheckoutOrderTx(tx, { tenant, plan: { id: plan.id, key: plan.key, name: plan.name }, quote: q, buyer: b, createdById: owner.userId, now: new Date(), coupon: null }, rz.createOrder);

        step("status before", describe(await readStatus(tx, tenant.id)));
        const first = await open(buyer);
        step("checkout", first);
        step("checkout again (double click)", await open(buyer));
        step("Razorpay orders created", rz.calls.filter((c) => c === "createOrder").length);

        const orderId = (first as { orderId: string }).orderId;
        const payment = rz.pay(orderId, "captured");
        step("customer pays in Checkout", `${payment.id} ${payment.status} ₹${(payment.amount / 100).toFixed(2)}`);
        const row = await tx.billingPayment.findUniqueOrThrow({ where: { razorpayOrderId: orderId } });
        const settle = () => issueInvoiceTx(tx, { paymentRowId: row.id, razorpay: { id: payment.id, method: "upi" }, seller, planModules: null, now: new Date() });
        const settled = await settle();
        step("settled (Checkout reply)", { invoice: settled.row.invoiceNumber, already: settled.already });
        const repeat = await settle();
        step("settled again (webhook)", { invoice: repeat.row.invoiceNumber, already: repeat.already });
        try {
          rz.pay(orderId, "captured");
          step("pay the same order again", "accepted (unexpected)");
        } catch (e) {
          step("pay the same order again", `refused by Razorpay: ${(e as Error).message}`);
        }
        step("status after paying", describe(await readStatus(tx, tenant.id)));
        step("checkout straight after paying", await open(buyer));

        const second = await rz.createOrder({ amountPaise: q.totalPaise, receipt: "simulated-second" });
        await tx.billingPayment.create({
          data: {
            tenantId: tenant.id, tenantName: tenant.name, planId: plan.id, planKey: plan.key, planName: plan.name,
            cycle: q.cycle, months: q.months, employees: q.employees, baseRupees: q.baseRupees,
            includedEmployees: q.includedEmployees, extraEmployees: q.extraEmployees, extraRateRupees: q.extraRateRupees,
            subtotalPaise: q.subtotalPaise, cgstPaise: q.cgstPaise, sgstPaise: q.sgstPaise, igstPaise: q.igstPaise,
            totalPaise: q.totalPaise, razorpayOrderId: second.id, buyer: { ...buyer, name: `${tenant.name} (other tab)` },
          },
        });
        const secondRow = await tx.billingPayment.findUniqueOrThrow({ where: { razorpayOrderId: second.id } });
        const secondPayment = rz.pay(second.id, "captured");
        const dup = await issueInvoiceTx(tx, { paymentRowId: secondRow.id, razorpay: { id: secondPayment.id, method: "upi" }, seller, planModules: null, now: new Date() });
        step("a second order paid anyway", "duplicateOf" in dup && dup.duplicateOf ? `held as duplicate of ${dup.duplicateOf.invoiceNumber}` : "applied (unexpected)");
        step("status at the end", describe(await readStatus(tx, tenant.id)));
        throw new Rollback();
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  console.log(steps.join("\n"));
  console.log("\nRolled back: nothing was written and no invoice number was used.");
}

async function main() {
  const slug = arg("tenant");
  if (!slug || !(ALLOWED_SLUGS as readonly string[]).includes(slug)) {
    fail(`--tenant must be one of: ${ALLOWED_SLUGS.join(", ")}. This script never touches a customer's company.`);
  }
  const tenant = await db.tenant.findUnique({ where: { slug }, select: { id: true, name: true, slug: true } });
  if (!tenant) fail(`No company with slug "${slug}" in this database.`);

  const realPayments = (await db.billingPayment.findMany({ where: { tenantId: tenant.id }, select: { razorpayOrderId: true } }))
    .filter((p) => !isMockId(p.razorpayOrderId));
  if (realPayments.length > 0) {
    fail(`${slug} has ${realPayments.length} real payment(s). Refusing to simulate on a company that has paid.`);
  }

  const planKey = arg("plan") ?? "core";
  const cycleArg = (arg("cycle") ?? "MONTHLY").toUpperCase();
  if (cycleArg !== "MONTHLY" && cycleArg !== "ANNUAL") fail("--cycle must be MONTHLY or ANNUAL.");
  const before = await readStatus(db, tenant.id);
  console.log(`${tenant.name} (${slug})\n  now:   ${describe(before)}`);

  if (flag("show")) return;
  if (flag("flow")) {
    console.log("\nRehearsing a Razorpay payment (mock Razorpay, rolled back):");
    await rehearseFlow(tenant, planKey);
    return;
  }

  const state = arg("state") as SimState | undefined;
  if (!state || !STATES.includes(state)) fail(`--state must be one of: ${STATES.join(", ")} (or use --show / --flow).`);
  const daysArg = arg("days");
  const days = daysArg === undefined ? undefined : Number(daysArg);
  if (days !== undefined && (!Number.isInteger(days) || days < 0 || days > 400)) fail("--days must be a whole number from 0 to 400.");

  const flags = await planFlags(state, days, planKey, cycleArg);
  const current = await db.tenant.findUniqueOrThrow({
    where: { id: tenant.id },
    select: { plan: true, trialEndsAt: true, paidUntil: true, billingPlanId: true, billingCycle: true },
  });
  console.log(`  set:   plan=${flags.plan} trialEndsAt=${flags.trialEndsAt?.toISOString() ?? "—"} paidUntil=${flags.paidUntil?.toISOString() ?? "—"} billingPlan=${flags.billingPlanId ? planKey : "—"} cycle=${flags.billingCycle ?? "—"}`);

  if (!flag("confirm")) {
    console.log("\nDry run — nothing changed. Add --confirm to apply.");
    return;
  }

  await db.$transaction(async (tx) => {
    await tx.tenant.update({ where: { id: tenant.id }, data: flags });
    await tx.auditEvent.create({
      data: {
        tenantId: tenant.id,
        actorType: "SYSTEM",
        action: "billing.simulated_state",
        entityType: "tenant",
        entityId: tenant.id,
        before: {
          plan: current.plan,
          trialEndsAt: current.trialEndsAt?.toISOString() ?? null,
          paidUntil: current.paidUntil?.toISOString() ?? null,
          billingPlanId: current.billingPlanId,
          billingCycle: current.billingCycle,
        },
        after: {
          simulated: true,
          by: "scripts/billing-simulate.ts",
          state,
          plan: flags.plan,
          trialEndsAt: flags.trialEndsAt?.toISOString() ?? null,
          paidUntil: flags.paidUntil?.toISOString() ?? null,
          billingPlanId: flags.billingPlanId,
          billingCycle: flags.billingCycle,
        },
      },
    });
  });
  console.log(`  after: ${describe(await readStatus(db, tenant.id))}\n\nDone. Put it back with: --state internal --confirm`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
