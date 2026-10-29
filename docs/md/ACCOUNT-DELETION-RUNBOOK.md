# Account deletion runbook

How Flowacord staff carry out an account-deletion request, end to end.
Written 28 Oct 2026 against the code on branch `play/legal-and-deletion`.

**Deletion is manual.** Nothing in FlowHRMS deletes an account by itself.
A request is complete only when every step below has been done, each check
has passed, and the requester has been told the outcome. Until then, do not
mark the request Answered or tell anyone their account is deleted.

Who may do this: a platform admin (signed in to `/platform`) with access to
the Supabase dashboard and the Cloudinary console. All SQL runs in the
Supabase SQL editor against the live project. Read every `SELECT` result
before running anything that changes data.

## Never delete these

| Table / store | Why it is kept | Published promise |
|---|---|---|
| `consent_records` | Proof of what was agreed (DPDP Act s.6(10)); append-only, with a database trigger | "Proof of consent … is kept for as long as we may need to show it" |
| `data_requests` | Proof the request was received and acted on | Same |
| `audit_events` | Security logs | "Security logs are kept for at least one year" |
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

## 4. Employee or admin account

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
DELETE FROM notifications WHERE "userId" = '<user id>';
DELETE FROM user_feature_exceptions WHERE "userId" = '<user id>';
DELETE FROM signup_verifications WHERE lower(target) = lower('<email>') OR target = '<phone>';
```

**d. Delete files.** For each membership (`<t>` = tenant id, `<m>` =
membership id):

| Where | Path | Delete unless the employer must keep it |
|---|---|---|
| Supabase Storage `company-media` | the `photoPath` values noted in c | Always delete (profile photo) |
| Supabase Storage `employee-documents` | `<t>/<m>/` | Documents |
| Supabase Storage `expense-receipts` | `<t>/<m>/` | Receipts |
| Supabase Storage `task-proof` | `<t>/<task id>/` for tasks assigned to them | Proof of work |
| Cloudinary | `flowhrms/<t>/profiles/<m>/` | Always delete |
| Cloudinary | `flowhrms/<t>/vault-documents/<m>/`, `…/expenses/<m>/`, `…/field-visits/<m>/` | Documents, receipts, visit photos |
| Cloudinary | `flowhrms/<t>/task-proofs/<task id>/` | Proof of work |

Task ids: `SELECT id FROM tasks WHERE "assigneeId" = '<m>';`

Supabase: dashboard → Storage → bucket → folder → select all → Delete.
Cloudinary: console → Media Library → Folders → `flowhrms/<t>/…` → select → Delete.
Deleting a document in the app removes only its database row; the file
stays until it is deleted here.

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

**Stop before deleting a company.** `scripts/delete-tenant.ts`
(`lib/platform/purge.ts`) also deletes that company's `audit_events`, which
breaks the one-year security-log promise, and it does not delete the
Supabase Storage files, the Cloudinary folder `flowhrms/<t>/`, or the
Supabase Auth users. Do not run it until the owner of FlowHRMS has decided
how the company's audit events are kept for a year (see "Open items").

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
```

- Supabase → Authentication → Users: search the email — no result.
- Supabase Storage: each folder from step 4d is empty (or holds only what the employer must keep).
- Cloudinary Media Library: the folders from step 4d are empty (same exception).
- The person cannot sign in to the app or the website.

## 7. Close the request and tell the person

In `/platform/data-requests`, set the request to **Answered** with a
response listing:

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

## Open items (owner decisions)

1. **Company deletion and audit logs** — `purgeTenant` deletes the
   company's audit events. Decide how they are kept for a year (for
   example: export them to an encrypted file kept for 12 months before the
   purge, or change `purgeTenant` to detach rather than delete them).
2. **Company deletion leftovers** — `purgeTenant` leaves Storage files,
   Cloudinary files and Supabase Auth users behind; section 4d/4f steps
   must be done for every member, or the script extended.
3. **Single-document deletion** in the app leaves the file in Cloudinary.
4. **Tooling** — every step here is manual SQL and console work. A
   dry-run-first script that lists and then performs section 4 for one
   person would make this repeatable; it does not exist yet.
