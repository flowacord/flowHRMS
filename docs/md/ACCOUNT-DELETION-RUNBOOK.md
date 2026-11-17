# Account deletion runbook

How Flowacord staff carry out an account-deletion request, end to end.
Written 28 Oct 2026 against the code on branch `play/legal-and-deletion`.
Updated 5 Nov 2026: route tracking, push notifications and field visits;
the read-only dry run (§0); files deleted with their records; company
deletion keeps audit events.
Updated 6 Nov 2026: **deletion in two steps** — close the account with one
click (§3b), and a scheduled job erases the rest within 90 days (§3c).

**How deletion works now (owner's decision, 6 Nov 2026).**

1. A platform admin checks the request (§1–§3) and runs the dry run (§0).
2. **Close account** in `/platform/data-requests` (§3b). At once: nobody can
   sign in again (status `DELETED`, Supabase sign-in banned, sessions
   ended), every membership ends as "has left" (unlinked from the company),
   route tracking off, push tokens deleted. The request is answered and the
   person emailed. Everything else is **kept, unlinked, for about three
   months**.
3. The **scheduled purge** (§3c), twice a week, erases each account from
   86 days after closing, so it is gone within the published 90 days.

Nothing is erased by a request alone, and nothing is erased before a
platform admin has pressed Close account. §4 is the manual fallback, for
when the automatic steps can't be used.

Who may do this: a platform admin (signed in to `/platform`) with access to
the Supabase dashboard and the Cloudinary console. All SQL runs in the
Supabase SQL editor against the live project. Read every `SELECT` result
before running anything that changes data.

## 0. Dry run first — every time

Before any step below, print what this deletion would do, and save the
output with the request:

```bash
cd apps/web
npx tsx --tsconfig scripts/tsconfig.json scripts/account-deletion-plan.ts --email person@example.com
#   or --user-id <uuid>; add --json to save it as a file
```

It is READ-ONLY: everything is read inside one `READ ONLY` database
transaction, and it has no mode that changes anything. It prints:

- **STOP** conditions — the only active owner of a company (§5 first), or a
  Flowacord platform admin (owner decision). Do nothing while any STOP shows.
- Every table and file, grouped by what happens to it, and why:

| Treatment | What | Rule |
|---|---|---|
| **DELETE** | Push tokens (`push_devices`, and their `push_outbox` rows), in-app `notifications`, `user_feature_exceptions`, `email_verifications`, `signup_verifications`, `identity_provisioning_operations`; **all route tracking**: `route_points`, `route_steps`, `route_signals`, `route_days`; the profile-photo file | Flowacord's own data, or where the person went, which no employer needs as a wage or attendance record (route-day summaries: owner's decision, 6 Nov 2026) |
| **ANONYMISE** | `users` (name, email, mobile, verified-mobile, status) and each membership's photo, blood group, vehicle | Promised: "profile erased" |
| **EMPLOYER** | Attendance, leave, tasks and proof, documents, expenses and receipts, payroll, salary, **field trips, visits and their photos, travel-allowance evidence**, performance | Work records: the employer says what the law requires it to keep (§4a). A record's file goes with it. |
| **KEEP** | `consent_records`, `data_requests`, `audit_events`, `billing_payments` | Evidence, security logs (≥ 1 year), tax invoices — published |
| **CHECK** (files only) | A stored link that is not filed under its own record in that company | Never deleted as part of the plan — look at it by hand |

- The Supabase Auth sign-in, and whether it still exists.
- Each promise on /delete-account, ✓ or ✗. **Do not proceed with a ✗.**

The treatments are code (`apps/web/src/lib/privacy/deletion-plan.ts`,
tested in `src/tests/account-deletion.test.ts`); change them there, not
here. Cloudinary links can be verified only where `CLOUDINARY_CLOUD_NAME` is
set — without it every Cloudinary file shows as CHECK and the script says so.

Run it again after §4 — every DELETE and ANONYMISE line should be gone (§6).

## Never delete these

| Table / store | Why it is kept | Published promise |
|---|---|---|
| `consent_records` | Proof of what was agreed (DPDP Act s.6(10)); append-only, with a database trigger | "Proof of consent … is kept for as long as we may need to show it" |
| `data_requests` | Proof the request was received and acted on | Same |
| `audit_events` | Security logs. A deleted person's events stay, showing "Deleted user"; a deleted company's are detached and kept (§5) | "Security logs are kept for at least one year" |
| `billing_payments` | Tax invoices and payment records | "Kept … tax law requires them" |

The person's email stays in `consent_records` and `data_requests`, as
evidence. That is disclosed on /delete-account.

## 1. Receive the request

Requests arrive four ways:

| Channel | What you see |
|---|---|
| App: Account → Delete account | `/platform/data-requests`, labelled **Account deletion**; details start "Account deletion requested from the FlowHRMS Android app" |
| Website: Privacy & consent → Delete my account | Same, "… on the FlowHRMS website" |
| Website: Withdraw my consent | Labelled **Consent withdrawn**: close the account and erase what the law allows — treat as an account deletion |
| Email to help@flowacord.com | Only in the mailbox — record it (below) |

Every request made in the app or on the website also emails the
SMTP_USER mailbox (help@flowacord.com in the current configuration).

**Record an email request** so it has a due date and shows in the inbox.
Before recording, ask the person to confirm from the email address on the
account (step 2). Then, in the SQL editor:

```sql
-- Find the account first
SELECT u.id, u.email, u."displayName", m."tenantId", t.name AS company, r.key AS role
FROM users u
JOIN tenant_memberships m ON m."userId" = u.id
JOIN tenants t ON t.id = m."tenantId"
JOIN roles r ON r.id = m."roleId"
WHERE lower(u.email) = lower('person@example.com');

-- Then record the request (one row per company the person belongs to)
INSERT INTO data_requests (id, "userId", email, "tenantId", "tenantName", type, details, status, "dueAt", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), '<user id>', '<email>', '<tenant id>', '<company name>', 'ERASURE',
        'Account deletion requested by email to help@flowacord.com on <date>.', 'OPEN',
        now() + interval '90 days', now(), now());
```

Set the request to **In progress** in `/platform/data-requests`.

## 2. Check who is asking

- **App or website request:** made while signed in, so it is linked to the
  account. No further proof is needed.
- **Email request:** reply to the email address **on the account** (not
  just the address the email came from, if they differ) and ask the person
  to confirm. Act only on confirmation from the account's address. Never
  ask for a password, ID number or bank details.
- If the person cannot reach that mailbox, ask their company's admin to
  confirm, and note that in the request.

## 3. Work out what kind of account it is

```sql
SELECT m.id AS membership_id, m."tenantId", t.name, r.key AS role, m.status,
       (SELECT count(*) FROM tenant_memberships o
          JOIN roles ro ON ro.id = o."roleId"
         WHERE o."tenantId" = m."tenantId" AND ro.key = 'OWNER' AND o.status = 'ACTIVE' AND o.id <> m.id) AS other_owners
FROM tenant_memberships m
JOIN tenants t ON t.id = m."tenantId"
JOIN roles r ON r.id = m."roleId"
WHERE m."userId" = '<user id>';
```

- **Employee or admin** (not the only active owner): section 4.
- **The only active owner of a company:** section 5 first, then section 4.
- **Several companies:** do section 4 for each membership; the login (step 4f)
  goes only after the last one.

## 3b. Close the account (the normal way)

1. Run the dry run (§0) and save its output with the request. Do nothing
   while it shows a STOP.
2. `/platform/data-requests` → the request → **Close account** → confirm.
   Shown only for account-deletion and consent-withdrawal requests linked to
   an account that is still open. It refuses (and says why) for the only
   owner of a company (§5 first) or a platform admin.
3. It does, in one transaction (`lib/privacy/account-closure.ts`):
   status `DELETED` and `closedAt`; each membership `DEACTIVATED` with
   `routeTracking` off, through the same "has left" steps as the admin
   screen (`lib/employees/leaving.ts`); push tokens deleted; the request(s)
   to delete the account answered (status Answered, the standard answer);
   an `account.closed` audit event, and a `member.account_deleted` event in
   each company's log. Then it bans the Supabase sign-in, ends its sessions,
   and emails the person.
4. If it says Supabase could not be reached, press **Close account** again
   later: on a closed account it only blocks the sign-in again. Until then
   the account is still refused everywhere (every request needs status
   ACTIVE).
5. The request card then shows "Account: closed on … · erased automatically
   by …". Tell the employer, if they ask, that their work records stay,
   under "Deleted user".

During the three months the email address and mobile number stay held: the
company cannot invite the same person again until the purge has run.

## 3c. The scheduled purge

`POST /api/cron/account-purge` (`lib/privacy/account-closure.ts`
`purgeClosedAccounts`), twice a week. For each account closed 86 or more
days ago (`lib/privacy/retention.ts`), at most 25 per run:

- the Supabase sign-in is deleted first — if that fails, nothing is erased
  and the account is tried again next run;
- the profile photo file is deleted (only if verified to be the
  membership's own; anything else is left for the orphaned-file sweep);
- deleted: push tokens, notifications, per-person feature settings,
  verification codes, invitation set-ups, and all route tracking (points,
  steps, signals, day summaries);
- anonymised: the login ("Deleted user", no email, mobile or sign-in) and
  each membership's photo, blood group and vehicle;
- an `account.purged` audit event.

Kept, as published: work records (under "Deleted user"), consent records,
data requests, security logs, tax invoices. The same run removes a deleted
company's detached security logs once they are a year old
(`metadata.closedCompany`, §5).

**Set-up (once, by the owner, on Hostinger):**

1. Environment variable `CRON_SECRET`: 64 random hex characters
   (`openssl rand -hex 32`). The same secret is used by every
   `/api/cron/*` job. Redeploy.
2. hPanel → Advanced → Cron Jobs → add, **Monday and Thursday at 03:00**:
   `0 3 * * 1,4 curl -s -X POST -H "Authorization: Bearer <CRON_SECRET>" https://hrms.flowacord.com/api/cron/account-purge > /dev/null`
3. First, a dry run: the same request with
   `-H "Content-Type: application/json" -d '{"dryRun":true}'` answers with
   counts (`due`, `closedCompanyAuditEventsRemoved`) and changes nothing.

Without `CRON_SECRET` the route answers 503 and nothing runs; closed
accounts then simply wait, still blocked.

## 4. Employee or admin account — manual fallback

Use this only if §3b/§3c can't be used (for example a request that isn't
linked to an account, or the purge failing for one account repeatedly).

The employer is the Data Fiduciary for work records. Flowacord deletes the
person's account and identity; the employer decides which work records the
law requires it to keep.

**a. Tell the employer.** Email the company's owner/admin: the person has
asked for their account to be deleted; which records must you keep by law
(attendance, leave, payroll, payslips, expenses, documents), and for how
long? Wait for the answer, or 14 days, whichever comes first, and record it
in the request. Do not guess the retention periods yourself.

**b. Mark them as left** if the company hasn't already: Admin → Employees →
the person → Status → **Has left** → save (or, in a support session, do it
for the company). This deactivates the membership, revokes pending invites, clears
any department headship and signs them out everywhere
(`lib/employees/leaving.ts`).

**c. Remove the profile extras** — not work records:

```sql
SELECT id, "photoPath", "bloodGroup", "fieldVehicleKey" FROM tenant_memberships WHERE "userId" = '<user id>';
-- Note each photoPath: the file must be deleted in step d.
UPDATE tenant_memberships SET "photoPath" = NULL, "bloodGroup" = NULL, "fieldVehicleKey" = NULL
WHERE "userId" = '<user id>';
DELETE FROM notifications WHERE "userId" = '<user id>';        -- their pending pushes cascade
DELETE FROM user_feature_exceptions WHERE "userId" = '<user id>';
DELETE FROM signup_verifications WHERE lower(target) = lower('<email>') OR target = '<phone>';
DELETE FROM email_verifications WHERE "userId" = '<user id>';
DELETE FROM identity_provisioning_operations WHERE "userId" = '<user id>';

-- Push tokens: this phone stops getting their notifications at once.
-- (Signing out removes the token too, but only on a phone that is still used.)
DELETE FROM push_devices WHERE "userId" = '<user id>';           -- push_outbox rows cascade

-- Raw route tracking, for every membership (<m>): location trails, deleted
-- whatever the employer keeps. route_days (the day's summary) is a work
-- record: §4a decides it, below.
DELETE FROM route_points  WHERE "membershipId" = '<m>';
DELETE FROM route_steps   WHERE "membershipId" = '<m>';
DELETE FROM route_signals WHERE "membershipId" = '<m>';
```

**Work records the employer does not need** (its answer in §4a), per
membership. Delete each record's files first (§4d), then the rows. The
route-day summary and field visits are listed here because they hold
places the person went:

```sql
-- Route-day summaries (distance, stops, last position)
DELETE FROM route_days WHERE "membershipId" = '<m>';
-- Field visits: visits and legs cascade from their trip. Travel-allowance
-- evidence (field_conveyances) belongs to its expense claim and goes only
-- with that claim (expense_claims cascade) -- an expense record, so §4a too.
DELETE FROM field_trips WHERE "membershipId" = '<m>';
```

Leave anything the employer must keep; say so in the answer (§7).

**d. Delete files.** Use the FILES list from the dry run (§0): it lists
every stored file, which record it belongs to, and whether it is verified to
sit under that record. Delete only verified files, and only those whose
record goes. Never delete a CHECK file as part of this — look at it: it may
be someone else's, or nothing of ours. For reference, where they live
(`<t>` = tenant id, `<m>` = membership id):

| Where | Path | Delete unless the employer must keep it |
|---|---|---|
| Supabase Storage `company-media` | the `photoPath` values noted in c | Always delete (profile photo) |
| Supabase Storage `employee-documents` | `<t>/<m>/` | Documents |
| Supabase Storage `expense-receipts` | `<t>/<m>/` | Receipts |
| Supabase Storage `task-proof` | `<t>/<task id>/` for tasks assigned to them | Proof of work |
| Supabase Storage `company-media` | `<t>/visits/…`: the `photoPath` of their `field_visits` | Visit photos |
| Cloudinary | `flowhrms/<t>/profiles/<m>/` | Always delete |
| Cloudinary | `flowhrms/<t>/vault-documents/<m>/`, `…/expenses/<m>/`, `…/field-visits/<m>/` | Documents, receipts, visit photos |
| Cloudinary | `flowhrms/<t>/task-proofs/<task id>/` | Proof of work |

Task ids: `SELECT id FROM tasks WHERE "assigneeId" = '<m>';`

Uploads from app builds before 26 Oct 2026 sit without the company in the
path: `flowhrms/<folder>/<m or task id>/…`. The dry run checks those too.

Supabase: dashboard → Storage → bucket → folder → select all → Delete.
Cloudinary: console → Media Library → Folders → `flowhrms/<t>/…` → select → Delete.
Cloudinary files are stored as **authenticated** (private): in the console
they are under the "Authenticated" delivery type, not "Upload".

Deleting a document in the app now deletes its file as well (from the
deploy after 5 Nov 2026; `api/v1/documents` DELETE, `lib/storage/remove.ts`).
Documents deleted before that left their files behind — see Open items.

If the employer must keep a record (for example payslips), leave the
record and its file, and say so in the answer (step 7).

**e. Anonymise the person:**

```sql
UPDATE users
SET "displayName" = 'Deleted user', email = NULL, phone = NULL, "phoneVerifiedAt" = NULL, status = 'DEACTIVATED'
WHERE id = '<user id>';
```

Their past actions in activity logs then show as "Deleted user". Work
records the employer keeps stay linked to the membership, which no longer
carries their name, contact details or photo — confirm with the employer
that this is acceptable where their records need a name (for example a
payslip already issued).

**f. Delete the sign-in** — only once every membership is done. Before
step e, note `"authUserId"`:

```sql
SELECT "authUserId" FROM users WHERE id = '<user id>';
```

Supabase dashboard → Authentication → Users → find that id → Delete user.
This removes the email, password hash and sessions held by Supabase Auth.
Then:

```sql
UPDATE users SET "authUserId" = NULL WHERE id = '<user id>';
```

## 5. The only owner of a company

Ask the owner which they want:

- **Hand over** — they name another person in the company to become
  owner. Make that person an owner first (check how in the admin screens
  at the time; this runbook does not cover it), confirm they can sign in
  as owner, then continue with section 4 for the requester.
- **Close the company** — tell them the company can export its data for 30
  days (Terms of Service §7). After 30 days, the company is deleted.

**Deleting a company** — only with the owner of FlowHRMS's approval, after
the 30 days, and never in bulk.

**From the platform (since 17 Nov 2026, preferred):** Companies → the bin
icon next to Suspend. It asks for a reason and the company's slug typed
again, then a code emailed to info@flowacord.com (like suspending). It
deletes, in order (`lib/platform/delete-company.ts`): the rows (one
transaction, `purgeTenant`; if it fails nothing changes), then the Supabase
Auth sign-ins of people left in no other company (never a platform admin's
or Flowacord support's), then the files — every file the company's records
pointed at (older Cloudinary uploads included) and whatever is left in
`<t>/` in the four buckets and `flowhrms/<t>/` on Cloudinary. What is kept
is as in step 2 below. The record is a platform audit event
`tenant.deleted` (no company link; `metadata.closedCompany`, so it goes
with the security log after a year), with counts and any file or sign-in
that couldn't be removed — remove those by hand as in step 4. Flowacord's
own workspace (plan INTERNAL) has no Delete button.

**By script (fallback):**

1. Dry run, and save the output with the request:
   `npm run delete-tenant -- --slug <slug>` (no `--confirm`: changes nothing).
   It lists what is deleted, what is kept, and what it **cannot reach**.
2. What is kept: the company's `audit_events` are **detached, not deleted**
   — the company link is cleared and each event names the closed company in
   `metadata.closedCompany` — so security logs outlive it for the promised
   year (decided 5 Nov 2026; `lib/platform/purge.ts`). Consent records and
   data requests are kept as evidence.
3. Delete: `npm run delete-tenant -- --slug <slug> --confirm <slug>`.
4. Then remove what the database delete cannot reach, as the dry run listed:
   - Supabase Storage: `<t>/` in `company-media`, `employee-documents`,
     `expense-receipts`, `task-proof`;
   - Cloudinary: the folder `flowhrms/<t>/`, and for each membership the
     pre-26-Oct folders `flowhrms/<folder>/<m>/`;
   - Supabase Auth: each sign-in it listed (people in no other company) —
     Authentication → Users → Delete user.
5. Check: `SELECT count(*) FROM tenants WHERE id = '<t>'` → 0; the Storage
   and Cloudinary folders are empty; the sign-ins are gone.

## 6. Check the deletion

Every check must pass before the request is closed.

```sql
-- No contact details left on the login
SELECT id, "displayName", email, phone, "authUserId", status FROM users WHERE id = '<user id>';
-- expect: 'Deleted user', NULL, NULL, NULL, DEACTIVATED

-- No profile extras, and every membership left
SELECT id, status, "photoPath", "bloodGroup" FROM tenant_memberships WHERE "userId" = '<user id>';
-- expect: DEACTIVATED (or SUSPENDED), NULL, NULL

-- Nothing else still names them
SELECT count(*) FROM users WHERE lower(email) = lower('<email>');                  -- expect 0
SELECT count(*) FROM notifications WHERE "userId" = '<user id>';                    -- expect 0
SELECT count(*) FROM signup_verifications WHERE lower(target) = lower('<email>');  -- expect 0
SELECT count(*) FROM push_devices WHERE "userId" = '<user id>';                     -- expect 0
SELECT count(*) FROM route_points  WHERE "membershipId" = '<m>';                    -- expect 0
SELECT count(*) FROM route_steps   WHERE "membershipId" = '<m>';                    -- expect 0
SELECT count(*) FROM route_signals WHERE "membershipId" = '<m>';                    -- expect 0
```

- Run the dry run (§0) again: no DELETE or ANONYMISE lines left, every
  promise ✓, and the sign-in shows "already gone".

- Supabase → Authentication → Users: search the email — no result.
- Supabase Storage: each folder from step 4d is empty (or holds only what the employer must keep).
- Cloudinary Media Library: the folders from step 4d are empty (same exception).
- The person cannot sign in to the app or the website.

## 7. Close the request and tell the person

With **Close account** (§3b) this is done for you: the request is answered
with the standard text (`closingAnswer`) and the person is emailed. For the
manual fallback, in `/platform/data-requests`, set the request to
**Answered** with a response listing:

- what was deleted;
- what was kept, by whom, and why (employer's records, tax invoices,
  consent records, this request, security logs);
- that copies may remain in encrypted backups until they are pruned, up to
  30 days (OPERATIONS.md), and are not restored into use.

Email the same to the person from help@flowacord.com. Signed-in requests
also show the answer on their Privacy & consent page until the account is
gone. Aim to finish well inside the 90-day limit.

## 8. Backups

- FlowHRMS backups are taken by hand each week into Google Drive and kept
  for 30 days (`npm run backup-prune`, OPERATIONS.md). Deleted data remains
  in backups taken before the deletion until they are pruned **and**
  emptied from the Google Drive Bin.
- Cloudinary files are not in these backups; deleting them in Cloudinary
  is final.
- If a backup is ever restored, re-apply every account deletion answered
  since that backup was taken, before anyone uses the restored data.

## Tested

5 Nov 2026, the dry run (§0) on the test employee in `demo-co` (read-only;
nothing changed): STOPs none; DELETE 1 push token, 1 notification, 807 route
points, 7 route signals; ANONYMISE profile photo and login; EMPLOYER 4
attendance days, 3 leave requests, 4 tasks, 1 payroll line, 2 route-day
summaries; KEEP 6 consent records, 1 data request, 19 audit events; sign-in
exists; every promise ✓. Two task-proof links in the seed data
(`https://res.cloudinary.com/test.jpg`) were correctly shown as CHECK, not
DELETE. The deletion steps themselves (§4) have not been run: that needs the
owner's approval of this runbook and of the dry-run output, on a test
account only.

## Open items (owner decisions)

1. **Company deletion and audit logs** — DECIDED 5 Nov 2026: detached and
   kept, not deleted (§5). Removed once a year old by the scheduled purge
   (§3c), from 6 Nov 2026.
2. **Company deletion leftovers** — FIXED 17 Nov 2026: the platform's
   Delete button removes the files and sign-ins too (§5). The
   delete-tenant script still deletes rows only, and lists the rest.
3. **Single-document deletion** — fixed in code 5 Nov 2026: the file is
   deleted with its record. Files of documents deleted before that deploy
   are still in Cloudinary/Storage with no record pointing at them: they
   are found by the scheduled orphaned-file cleanup (below), dry run
   first.
4. **Route-day summaries** — DECIDED 6 Nov 2026: deleted with the rest of
   the route tracking at the purge.
5. **Tooling** — DONE 6 Nov 2026: Close account (§3b) and the scheduled
   purge (§3c). Not yet run on a real account: first test it on a test
   employee in `demo-co` after the deploy (close, check sign-in is refused,
   then run the purge dry run).

## Orphaned-file cleanup (scheduled)

**What it does.** Once a week a job looks for files in Cloudinary (under
`flowhrms/`) and in the private Storage buckets (`company-media`,
`employee-documents`, `expense-receipts`, `task-proof`) that no database row
points at any more — documents deleted before 5 Nov 2026 (open item 3
above), uploads whose record was never saved (the phone uploads first, then
saves), replaced photos and logos. It lists them and, only when switched on,
removes them.

A file counts as orphaned only when **all** of these hold:

- it sits in our own folder layout (Cloudinary `flowhrms/<company>/<folder>/…`
  or the older `flowhrms/<folder>/<owner>/…`; Storage `<company>/…` as each
  bucket lays it out). Anything else is never touched;
- no row refers to it: `tenants.logoPath`, `tenants.splashPath`,
  `tenants.idCardBackgroundPath`, `tenant_memberships.photoPath` (support
  members included), `employee_documents.path`, `expense_receipts.path`,
  `proof_files.path`, `field_visits.photoPath`;
- it is more than **7 days** old (an upload whose record is still being saved
  is young).

It refuses to delete anything — and says why in its report — when the
database read fails or returns no references while files exist, when the
references match none of the files, or when more than half of the files
(overall, or of one store with 20 files or more) look orphaned: that is the
pattern of a bug, not of real orphans. It deletes at most **200** files a
run, oldest first, reads the references a second time just before deleting,
stops after 10 failures in a row, and writes one platform audit event
(`storage.orphan_files_swept`, counts only) for every deletion run.

Code: `src/lib/storage/orphan-plan.ts` (the rules), `orphan-sweep.ts` (the
run), `orphans.ts` and `src/app/api/cron/orphan-files/route.ts` (the job),
`scripts/orphan-files.ts` (the same from the command line).

**Dry run first.** Until `ORPHAN_CLEANUP_DELETE=on` is set, every run is a
dry run: nothing is deleted, and the answer lists the orphans found
(Cloudinary public ids and Storage paths only, at most 200). From the
command line, for the full list:

```
cd apps/web
npx tsx --tsconfig scripts/tsconfig.json scripts/orphan-files.ts          # dry run
npx tsx --tsconfig scripts/tsconfig.json scripts/orphan-files.ts --json   # dry run, JSON
```

Review that list. No bulk deletion runs in production until its dry-run
output has been reviewed and approved by the owner.

**Turning deletion on.** After the dry run is approved, set
`ORPHAN_CLEANUP_DELETE=on` in the Hostinger environment and redeploy. Any
other value (or none) keeps it a dry run. To turn it off again, remove the
setting. From the command line, deleting needs both the setting and
`--delete`:

```
ORPHAN_CLEANUP_DELETE=on npx tsx --tsconfig scripts/tsconfig.json scripts/orphan-files.ts --delete
```

**The cron job (Hostinger).** Weekly, Sunday 04:00:

```
0 4 * * 0 curl -s -X POST -H "Authorization: Bearer <CRON_SECRET>" https://hrms.flowacord.com/api/cron/orphan-files
```

`CRON_SECRET` must be set on Hostinger: 64 random hex characters (for
example `openssl rand -hex 32`). Without it (or with a shorter one) every
`/api/cron/*` route answers 503 and does nothing; a wrong one gets 401.
Never put the secret in a document or a commit — only in the Hostinger
environment and the cron line.
