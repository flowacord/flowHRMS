# Mobile number as every user's identity — design

Date: 05-12-2026 · Branch: `users/mobile-number` (from main `dfc29a0`) · Worktree: `C:\dev\FlowHRMS-mobile`
Status: APPROVED by the owner on 05-12-2026 (reviewer check done). Marks: **[owner]** = the owner decided it in conversation; **[call]** = Claude's proposal, the owner can overturn it.

## 1. Why

Many staff at FlowHRMS customers (Indian SMEs) have no email address. Today the app knows people by email, and only email can sign in. So a person added with only a mobile can never log in. The owner wants the mobile number to be the one thing every person always has. It should say who they are and let them sign in. And because it is personal, it must stay hidden from everyone who has no reason to see it.

Success looks like this:
- anyone on the payroll can sign in with their mobile and password, on the web or the phone app, whether or not they have an email;
- no screen shows a full number unless someone with a reason presses Show, and every Show is on record;
- a number can't be quietly changed to take over someone's sign-in.

## 2. Goals

1. **Required, unique, Indian only [owner].**
   - Every person has a mobile, `+91` followed by 10 digits starting 6–9. No two accounts share one.
   - Two exemptions **[call]**: the Flowacord support identity (`users.supportOfUserId` set, not a person), and closed or erased accounts (`status = DELETED`), whose number the purge clears.
2. **Sign in with email or mobile, plus password [owner].**
   - One box on the web sign-in page and the phone app takes either. Both work for every user who has them.
   - A mobile may be typed as 10 digits, with `+91`/`91`/`0`, or with spaces; it is tidied before lookup **[call]**.
3. **Locked [owner].** Nobody edits a number directly: not the person, admins, or the API. The only ways it changes are:
   - an approved number-change request (§6);
   - closing the account, which frees it at once **[owner]**;
   - correction while an invitation is still pending, which also goes through a request (§6.5).
4. **Masked everywhere by default [owner].**
   - Shown as `+91 XXXXXXXX45`: the country code and last two digits, the rest as X.
   - A **Show** button exists only in the places in §5, for the roles listed there. Every Show is written to the audit log.
5. **Country picker with flags [owner].** Each mobile input has a separate country selector with a flag. Only 🇮🇳 India (+91) can be picked; other countries are visible but greyed out ("coming later").
6. **Password reset for people with or without email [owner: both].**
   - Admin reset: a one-time link sent on WhatsApp.
   - Self-service code by SMS: built now, switched off until MSG91 is set up.
   - People with an email keep today's email link.

## 3. Non-goals

- Numbers from other countries. The picker is ready for them, but they stay disabled.
- Signing in with a one-time SMS code instead of a password.
- Proving a number belongs to the person by an SMS code when they are added. `phoneVerifiedAt` stays as it is; SMS verification can come with MSG91 later.
- Changing the users table's primary key. `users.id` stays, and so do the 7 tables that point to it.
- Changing the company/legal/billing phone numbers (`lib/consent/documents.ts` CONTROLLER phone, `lib/billing/seller.ts`) or the sales-enquiry phone (`DemoRequest.phone`). They aren't user mobiles.

## 4. Anti-goals (would be failure even if it "works")

- The sign-in page, forgot-password page or any API revealing whether a given number is registered, to someone not signed in. (Exception, as today: company sign-up says "already registered, please sign in", see §8.4.)
- A full number in a list, search result, tile, notification, export, log line, error message or audit-log view.
- Anyone approving a change to their own number, or a change they raised themselves.
- An approved change that leaves the old number still able to sign in.
- A person without email being sent an email, or seeing a made-up address anywhere.

## 5. Masking and the Show button

**One shared helper [call]:**
- `maskMobile("+919876543245") → "+91 XXXXXXXX45"`, in `packages/validation`, so web and phone use the same code.
- `null` shows as "Not set" (only the exempt accounts).
- Server responses carry **only the masked form**. The full number is sent only by a dedicated Show endpoint, after a permission check, and every call to it is audited.

**Show button appears in exactly these places:**

| Place | Who can press Show |
|---|---|
| Employee detail page (web `admin/employees/[membershipId]`) and the phone app's employee card/detail | Owner, Super Admin, Admin, HR: anyone in their company. Manager and Team Leader **[owner]**: only people in their reporting line, direct and indirect **[call]** |
| The person's own Account screen (web and phone app) | The person, for their own number |
| Platform company page (`platform/companies/[id]`, owner's mobile) | Flowacord platform admins |

The phone app's tap-to-call and WhatsApp buttons on an employee card work only after Show, for the same people. Everyone else sees the masked number without call buttons **[call]**.

**Strictly masked, no Show:**
- the employee list (cards and the "contact" column);
- the attendance team roster (`/api/v1/attendance/today` `teamRoster[].phone`);
- the phone app's employee list;
- the platform company list (table and cards);
- the ID-card designer previews.

**ID cards:** the optional "phone" field prints the masked number **[call]**, because a printed card is outside the app's control.

**Search:**
- Typing a full or partial number still finds people: the employee search and the platform company search. Results show only masked numbers.
- The phone app searches on the server or on masked data, never by holding full numbers on the device **[call]**.

**Audit of Show:** event `user.mobile_revealed` records who, whose, where (screen) and when. Never the number itself.

**Bugs to remove on the way (found in recon):**
- `api/v1/employees/route.ts:103` returns a made-up `"+91 98290 11223"` when a person has no phone. It must return null.
- `api/v1/account/route.ts` sends a placeholder `"+91 (Not set)"` and compares edits against it. The phone edit goes away (§6), so this goes too, along with the phone app's matching logic in `app/(tabs)/profile.tsx`.

## 6. Changing a number: requests

**6.1 Who raises it [owner, option 1].**
- The person, from their Account screen (web or phone app): new number plus reason.
- Or someone above them, from the employee's detail page: new number plus reason, on the employee's behalf.

**6.2 Who decides [owner].**
- "Someone above the person": the same people other requests already go to (`lib/actions/audience.ts`), i.e. the reporting manager, department head, HR and owners.
- **[call]** The reporting manager and department head are asked because of the reporting line, as field trips already work. Owner, Super Admin, Admin and HR are asked because of their role. The new permission `employees.mobile_change.approve` is given by default to Owner, Super Admin, Admin, HR, Manager and Team Leader, in existing companies too. Managers and Team Leaders can decide only for people in their reporting line, matching the Show rule.
- The person whose number it is, and whoever raised the request, are never in the audience.
- The first decision wins, as for overtime.
- Approve or reject; rejecting needs a short note **[call]**.

**6.3 Edge cases [call]:**
- **An Owner's own number:** goes to the company's other Owners. If there is no other Owner, it goes to Flowacord (platform page, "Mobile change requests").
- **Someone with no one above them in their company** (e.g. a lone Admin with no Owner present): also Flowacord.
- **The new number** must be valid, Indian and not used by anyone else. This is checked when the request is raised and again when it is approved (someone may have taken it in between). The person may have only one open request at a time.
- **Pending requests** are cancelled automatically if the person leaves or the account is closed.

**6.4 What approval does:**
- In one transaction: the number changes, the old number stops working for sign-in, and the request closes.
- **The number belongs to the person, not to one company** (see §6.7).
- Audit event `user.mobile_changed` with `reason`, `requestedBy`, `decidedBy`, `requestId`, and the old and new numbers.
- The activity log shows those numbers masked **[call: the stored audit row keeps the full numbers so a mistake can be traced and undone; screens never show them unmasked]**.
- The person gets a notification: "Your mobile number was changed to +91 XXXXXXXX45".

**6.5 Wrong number at the invitation stage:** the same request flow is used. On approval, the old invitation link is withdrawn, and the employee page shows "Send invitation on WhatsApp" to the people who can invite **[call]**. A WhatsApp link opens on the presser's own phone, so nothing is sent automatically.

**6.7 People in more than one company [owner: every company approves].**
- One request is raised. It becomes one approval tile in **each** company the person belongs to (one `ActionRequest` per company, all linked to the same `mobile_change_requests` row) **[call on mechanics]**.
- Inside each company the normal audience applies (6.2), and the first decision there counts for that company.
- The number changes only when **every** company has approved. A rejection in any company rejects the whole request, and the other companies' tiles are cancelled.
- If the person leaves one company while it is pending, that company's approval is no longer needed. If they leave all of them, or the account is closed, the request is cancelled.
- A person in one company only gets the plain flow in 6.2.

**6.8 Closing and erasing an account.**
- **Closing [owner]:** closing frees the number straight away. `closeAccount` (`lib/privacy/account-closure.ts`) clears `users.phone` in the same transaction that closes the account, under the trigger allowance (§7), and records it in the closing audit event (masked). Pending number-change requests are cancelled.
- **Erasing [call]:** the numbers in its `mobile_change_requests` rows and `user.mobile_changed` audit rows are cut down to the masked form (`+91 XXXXXXXX45`). The reason, the dates and who asked and decided are kept.

**6.6 Storage [call]:**
- New table `mobile_change_requests`: id, tenantId, userId, oldPhone, newPhone, reason, requestedById, status (PENDING / APPROVED / REJECTED / CANCELLED), decidedById, decidedAt, decisionNote, createdAt.
- New `ActionRequestKind` `MOBILE_CHANGE`, so it appears in the existing approval tiles on web and phone.

## 7. Database rules (enforced by Postgres, not just the screens)

Migration `<timestamp>_mobile_identity` **[call on shape]**:
- **Format:** CHECK `phone IS NULL OR phone ~ '^\+91[6-9][0-9]{9}$'`.
- **Required:** CHECK `phone IS NOT NULL OR "supportOfUserId" IS NOT NULL OR status = 'DELETED'`.
- **Unique:** already present.
- **Lock (trigger):** `BEFORE UPDATE OF phone ON users` refuses the change unless the transaction has set `SET LOCAL flowhrms.mobile_change = '<reason key>'`. Only these code paths set it:
  - the approval in §6.4 (value = request id);
  - account closing and the purge in `lib/privacy/account-closure.ts`;
  - a Flowacord-only maintenance script that writes an audit event.
- **Inserts:** the trigger doesn't apply to INSERT; a new user is created with their number.
- **Before applying to live:** a pre-check must find zero users who break the rules. As of 05-12-2026 only the support identity and one closed account have no phone, and both are exempt. The migration is applied to live only with the owner's OK, like every live change.
- **Sample data:** `scripts/sample-data.ts` must give its invented people made-up numbers (the live sample company already uses `+917000000001…036`).

## 8. Sign-in (approach B, chosen by the owner)

**8.1 Web.**
- The sign-in form posts `{ identifier, password }` to a new server action or route. It no longer calls Supabase from the browser.
- The server works out the identifier:
  - if it looks like a mobile, normalise it to `+91…` and find the user by `users.phone`;
  - otherwise treat it as an email and use it as today.
- For a mobile, the server gets that person's Supabase sign-in address (§8.3) and calls `signInWithPassword({ email, password })` with the server Supabase client, so the session cookies are set exactly as now.
- Anything else the current form does after signing in (redirect `next`, workspace pick, left-over sign-up handling `lib/signup/left-over-sign-in.ts`) keeps working.

**8.2 Phone app.** `POST /api/v1/auth/sign-in` accepts `identifier` (keeping `email` as an alias for older app builds) and does the same lookup.

**8.3 People without email.**
- **Invitations [call, needed for goal 2]:** today `lib/invites/actions.ts` creates no invitation for someone without email, and resend refuses. This work adds a WhatsApp invitation path. The invitation link (the same token as email invitations, recorded in `EmployeeInvite` with a new "sent by WhatsApp" marker instead of `sentToEmail`) is opened in WhatsApp by the admin who added the person. The person opens it, sets a password, and from then on signs in with mobile + password. People already added without email get the same button on their employee page.
- When someone is added with no email, their Supabase sign-in is created at that moment with a hidden address, `<users.id>@no-email.flowhrms.invalid` **[call]**. The `.invalid` domain can never receive mail.
- Today the invite flow creates no sign-in for them, so the accept flow must also create one if it is missing. That covers people invited before this change.
- The hidden address is stored only in Supabase. `users.email` stays empty, and the address never appears on any screen, in an API response or in an email.

**8.4 Safety.**
- One wording for every failure: "Wrong email/mobile or password". The same work is done whether or not the number exists.
- The existing rate limiter (`lib/security/rate-limiter.ts`) applies per identifier and per IP.
- The sign-up "is this number taken?" live check (`lib/signup/contact-check.ts`) and the final sign-up step keep today's behaviour: a taken number is refused with "already registered, please sign in" **[call]**. A company owner needs that answer, and the check is already rate-limited (40 per 10 minutes per IP).

## 9. Password reset

**9.1 Email users:** unchanged (email link).

**9.2 Admin reset [owner].**
- "Reset password" on the employee detail page, web and phone app.
- Who can use it: Owner, Super Admin, Admin and HR, never on themselves, and never on someone with more access than them (the same rule as `emailChangeRefusal` in `lib/invites/policy.ts`).
- It creates a one-time reset link, valid 24 hours **[call]**, and opens WhatsApp to the person's number with the link, the same way invites are sent. If the person has an email, it is emailed as well.
- Audit `user.password_reset_link_created`. The link is never written to the audit log.

**9.3 SMS self-service [owner: build now, switched off].**
- On the forgot-password page, a mobile number gets a 6-digit code by SMS via `lib/sms/msg91.ts`. The code plus a new password resets it.
- It works only when `SMS_RESET_ENABLED=on` and the MSG91 settings are present.
- Until then, entering a mobile shows: "Ask your company's admin or HR to send you a reset link on WhatsApp."
- The reply never reveals whether the number exists.
- Codes expire after 10 minutes, at most 5 tries, rate-limited **[call]**.

## 10. Every place that changes (from recon, 05-12-2026)

**Database:** `prisma/schema.prisma` (User checks, `mobile_change_requests`, `ActionRequestKind.MOBILE_CHANGE`) plus the migration and trigger in §7.

**Shared rules:** `packages/validation` gets `maskMobile` and a country list in which only India is enabled. The existing `indianMobile`/`normaliseIndianMobile` stay. The unused `lib/invites/policy.ts` `normaliseMobile` is removed **[call]**.

**Web forms, which get the country picker and a required mobile:**
- the invite form (`admin/employees/new/InviteEmployeeForm.tsx`, already required);
- the sign-up form (`(auth)/start/StartTrialForm.tsx`; the mobile becomes required, and the work email stays required for company owners **[call: the owner's email is used for verification and tax invoices]**);
- the sign-in form (identifier box);
- the forgot-password form;
- the new number-change request form.

**Web screens, masked plus Show as in §5:**
- `admin/employees/page.tsx` (list);
- `admin/employees/[membershipId]` (`EmployeeForm.tsx` phone field becomes masked + Show, plus "Request number change" and "Reset password");
- the account page (adds masked number, Show and "Request change");
- `platform/page.tsx` (`phoneText` replaced by the mask);
- `platform/companies/[id]` (masked + Show);
- the ID-card components;
- approval tiles for `MOBILE_CHANGE`.

**API (`app/api/v1`):**
- `employees` GET returns masked, without the made-up number; POST takes `mobile` (unchanged).
- `account` GET returns masked; PUT no longer accepts `phone`.
- `attendance/today` returns a masked roster.
- `auth/sign-in` accepts `identifier`.
- `auth/sign-up`: mobile required.
- New: reveal (Show), mobile-change raise/decide, admin password reset, forgot-password SMS.

**Other server code:**
- `lib/invites/actions.ts` (create the hidden-address sign-in for no-email people; WhatsApp unchanged);
- `lib/invites/accept.ts` (create a sign-in if missing);
- `lib/platform/provision.ts`, `lib/auth/workspace-actions.ts` (owner phone copy, unchanged but checked);
- `lib/platform/support-actions.ts` (support identity stays exempt);
- `lib/privacy/account-closure.ts` (purge sets the trigger allowance);
- `lib/actions/*` (new kind and its audience).

**Phone app (`apps/mobile`)**, which ships by OTA because no native module is needed (flags are emoji):
- `app/login.tsx` (identifier box; sign-up mobile with the picker);
- `app/(tabs)/profile.tsx` (masked + Show; the edit becomes "Request change");
- `components/ui/EmployeeCard.tsx` (masked; call/WhatsApp after Show);
- `app/(tabs)/employees.tsx` (add form picker; search);
- `app/(tabs)/attendance.tsx` roster;
- a forgot-password screen;
- approval tiles.
- Old app builds (versionCode ≤ 4) keep working through the `email` alias and simply see masked numbers.

**Seeds and tests:** `prisma/seed.ts`, `tests/integration-fixtures.ts` and `scripts/sample-data.ts` all give numbers.

## 11. Rollout order [call]

1. Build on `users/mobile-number`, with tests. No pushes, merges or live changes without the owner's OK.
2. Owner checks it on screen (local preview).
3. With the owner's OK: apply the migration to live after the pre-check, then merge by PR (main auto-deploys), then publish the phone OTA.
4. Later, when MSG91 is ready: set `SMS_RESET_ENABLED=on`.

## 12. Left to the builder

- Exact screen layout and copy, following the existing components and the house wording style (plain, short).
- File and function names inside the boundaries above.
- How the country picker is drawn (emoji flags; no new native dependency).
- Test split (unit for mask, identifier parsing, audience, refusal rules; integration for the trigger and sign-in lookup).
