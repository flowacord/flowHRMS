/**
 * Enable Row Level Security on every tenant-owned table.
 *
 * WHY, given the app already scopes every query by tenant:
 * defence in depth. If a future query forgets its `tenantId`, or someone
 * obtains the anon/authenticated key, RLS is the fence that still holds.
 * The app connects as the table owner (postgres), which BYPASSES RLS, so
 * enabling this does not change application behaviour — it removes a way
 * for anything *else* to read the data.
 *
 * What this deliberately does NOT do: write per-tenant USING policies
 * keyed on a JWT claim. The app resolves tenancy server-side from the
 * session, not from a database role, so a claim-based policy would be
 * decoration — it would never be consulted on the path we actually use.
 * Locking the tables to the owner is the honest version of that promise.
 *
 * Two fences, both about Supabase's public Data API (the REST API that the
 * publishable key in the app and on the website can reach):
 *
 * 1. RLS on EVERY table in `public`: the list below, and any table it
 *    misses (catalogue tables, `_prisma_migrations`, anything a future
 *    migration adds). No policies, so the API roles see nothing.
 * 2. The API roles (`anon`, `authenticated`) lose their table, sequence and
 *    function privileges in `public`, now and for objects created later.
 *    Supabase grants them everything by default; FlowHRMS never uses the
 *    Data API (the server connects as the owner; the apps use Supabase only
 *    for sign-in), so nothing needs them.
 *
 * Neither fence stops the SERVICE ROLE key: it bypasses RLS by design. That
 * key stays on the server only (never in the app, never in git).
 *
 * Usage:
 *   npx tsx scripts/setup-rls.ts            apply (safe to repeat)
 *   npx tsx scripts/setup-rls.ts --status   report only, changes nothing
 *   npx tsx scripts/setup-rls.ts --rollback undo both fences
 */
import { config as loadEnv } from "dotenv";
import { Client } from "pg";

loadEnv({ path: [".env.local", ".env"], quiet: true });

/** Every table that holds tenant-owned data. */
const TENANT_TABLES = [
  "tenants",
  "tenant_memberships",
  "roles",
  "role_permissions",
  "tenant_module_settings",
  "tenant_feature_settings",
  "user_feature_exceptions",
  "tenant_policies",
  "audit_events",
  "branches",
  "shifts",
  "attendance_records",
  "attendance_punches",
  "overtime_requests",
  "performance_events",
  "employee_badges",
  "performance_boosts",
  "rewards",
  "reward_redemptions",
  "kudos",
  "leave_requests",
  "tasks",
  "task_proofs",
  "proof_files",
  "notifications",
  "employee_documents",
  "salary_components",
  "salary_structures",
  "salary_structure_lines",
  "payroll_runs",
  "payroll_lines",
  "payroll_adjustments",
  "departments",
  // Invitation tokens are hashed, but the row still says who was invited
  // to which company and when — tenant data either way.
  "employee_invites",
  "action_requests",
  "action_request_recipients",
  "users",
  // Not tenant-owned — a prospect has no company here yet — but it holds
  // the name and phone number of people who are not even customers. If
  // anything on this list deserves a second fence, it is this.
  "demo_requests",
  // Expenses (EXPENSES-MODULE.md §9): claims carry amounts and receipts.
  "expense_claims",
  "expense_receipts",
  "expense_claim_transitions",
  "expense_settlements",
  "expense_counters",
  // DPDP consent proof and rights requests: personal data about people
  // who may not even be customers any more. Same fence as everything else.
  "consent_notices",
  "consent_records",
  "data_requests",
  "email_verifications",
  "platform_settings",
  // Billing: what each company paid, and the tax invoices issued for it.
  "billing_plans",
  "billing_payments",
  "invoice_counters",
  "coupons",
  // Job titles and the access each carries.
  "designations",
  // Sign-up codes: hashes only, but tied to emails and phone numbers.
  "signup_verifications",
  // Codes emailed to Flowacord before a company is suspended or its trial
  // ended (hashes only). Created with RLS on; listed so a re-run keeps it.
  "platform_action_codes",
  // Flowacord's record of live-site errors (scrubbed) and of backups.
  "platform_errors",
  "platform_backups",
  // Who opened which company as Flowacord support, and when.
  "support_sessions",
  // Field visits (FIELD-VISITS-MODULE.md §8): where people went, and when.
  "field_places",
  "field_trips",
  "field_visits",
  "field_legs",
  // The evidence behind a travel allowance claim.
  "field_conveyances",
  // Route tracking (ROUTE-TRACKING.md): where enrolled people were between
  // check-in and check-out, what their phone reported, and each day's summary.
  "route_points",
  "route_steps",
  "route_signals",
  "route_days",
  // Push notifications (PUSH-NOTIFICATIONS.md): the phones that get them,
  // and what is still to be sent to each.
  "push_devices",
  "push_outbox",
  // Invitation sign-in set-ups that need following up: emails and sign-in ids.
  "identity_provisioning_operations",
  // Request counters for rate limiting (hashed keys only).
  "rate_limit_entries",
  // Mobile number changes: the old and new number of a person (person-level,
  // no tenantId), each company's vote on it, and password resets in progress
  // (token hashes only). Server-only, like every table here: RLS, no policy.
  "mobile_change_requests",
  "mobile_change_votes",
  "password_resets",
];

const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL / DIRECT_URL is not set. See SETUP.md.");
  process.exit(1);
}

const client = new Client({ connectionString });
const mode = process.argv.includes("--rollback")
  ? "rollback"
  : process.argv.includes("--status")
    ? "status"
    : "apply";

/** Supabase's public Data API roles. */
const API_ROLES = "anon, authenticated";

/** Every ordinary or partitioned table in `public`, so nothing can be missed. */
async function publicTables(): Promise<string[]> {
  const { rows } = await client.query<{ table: string }>(
    `select c.relname as table
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
     order by c.relname`,
  );
  return rows.map((r) => r.table);
}

/** Prints the state of both fences. True when everything is fenced. */
async function report(): Promise<boolean> {
  const { rows } = await client.query<{ table: string; rls: boolean; policies: number }>(
    `select c.relname as table, c.relrowsecurity as rls,
            (select count(*) from pg_policies p
              where p.schemaname = 'public' and p.tablename = c.relname)::int as policies
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
     order by c.relname`,
  );
  const off = rows.filter((r) => !r.rls);
  const withPolicies = rows.filter((r) => r.policies > 0);
  const grants = await client.query<{ grantee: string; objects: number }>(
    `select grantee, count(*)::int as objects from (
       select grantee, table_name as name from information_schema.role_table_grants
         where table_schema = 'public' and grantee in ('anon', 'authenticated')
       union
       select grantee, object_name from information_schema.role_usage_grants
         where object_schema = 'public' and grantee in ('anon', 'authenticated')
       union
       select grantee, routine_name from information_schema.role_routine_grants
         where routine_schema = 'public' and grantee in ('anon', 'authenticated')
     ) g group by grantee order by grantee`,
  );
  const missing = TENANT_TABLES.filter((t) => !rows.some((r) => r.table === t));

  console.log(`RLS on ${rows.length - off.length} of ${rows.length} tables in public.`);
  for (const r of off) console.log(`  RLS OFF      ${r.table}`);
  for (const r of withPolicies) {
    console.log(`  has policy   ${r.table} (${r.policies}): a policy can open a table to the API roles`);
  }
  if (grants.rows.length === 0) console.log("API roles (anon, authenticated): no privileges in public.");
  for (const g of grants.rows) console.log(`  ${g.grantee} still has privileges on ${g.objects} object(s) in public`);
  for (const t of missing) console.log(`  (listed but not in the database: ${t})`);
  return off.length === 0 && withPolicies.length === 0 && grants.rows.length === 0;
}

async function main() {
  await client.connect();

  if (mode === "status") {
    if (!(await report())) process.exitCode = 1;
    return;
  }

  const tables = await publicTables();
  const unlisted = tables.filter((t) => !TENANT_TABLES.includes(t));
  if (unlisted.length > 0) console.log(`Also fencing tables not on the list: ${unlisted.join(", ")}`);

  // All or nothing: a failure part-way leaves the database as it was.
  await client.query("begin");
  try {
    for (const table of tables) {
      if (mode === "rollback") {
        await client.query(`alter table public."${table}" disable row level security`);
      } else {
        // No permissive policy: nothing may read these tables through the
        // API keys. The application connects as the owner and is unaffected.
        await client.query(`alter table public."${table}" enable row level security`);
      }
      await client.query(`drop policy if exists "stf_owner_only" on public."${table}"`);
    }

    const verb = mode === "rollback" ? "grant" : "revoke";
    const dir = mode === "rollback" ? "to" : "from";
    for (const kind of ["tables", "sequences", "functions"]) {
      await client.query(`${verb} all on all ${kind} in schema public ${dir} ${API_ROLES}`);
      // Objects a later migration creates (as this same owner) follow suit.
      await client.query(`alter default privileges in schema public ${verb} all on ${kind} ${dir} ${API_ROLES}`);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  }

  console.log(
    mode === "rollback"
      ? `RLS off, and Supabase's default API-role privileges restored, on ${tables.length} tables.`
      : `RLS on, and API-role privileges removed, on ${tables.length} tables.`,
  );
  const fenced = await report();
  if (mode === "apply" && !fenced) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e?.message ?? e);
    process.exitCode = 1;
  })
  .finally(() => client.end());
