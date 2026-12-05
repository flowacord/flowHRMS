# Mobile Number as Identity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every person has a required, unique, locked Indian mobile number. They can sign in with it (or with email) plus a password. It is shown masked everywhere, with audited Show buttons. It changes only through approved requests.

**Architecture:**
- Postgres enforces format, presence and the lock (a trigger allowed only through a transaction-local setting).
- Sign-in goes through our server, which turns a mobile into the person's Supabase sign-in address. People without email get a hidden `.invalid` address.
- Number changes reuse the action-request (approval tile) system, with one tile per company.
- Masking happens on the server; full numbers leave the server only through one audited reveal endpoint.

**Tech Stack:** Next.js (apps/web, read `node_modules/next/dist/docs/` before touching routing or server actions — AGENTS.md), Prisma + Postgres (Supabase), Supabase Auth, Vitest, Expo React Native (apps/mobile), shared Zod rules in `packages/validation`.

**Spec:** `docs/superpowers/specs/2026-12-05-mobile-number-design.md` (approved 05-12-2026). Section numbers below (§n) refer to it.

## Global Constraints

- **Mobile format:** `+91` followed by 10 digits starting 6–9, regex `^\+91[6-9][0-9]{9}$`. India only; other countries are shown greyed out with "Coming later" and can't be selected.
- **Mask format:** `+91 XXXXXXXX45` (country code, space, eight `X`, last two digits). No number gives "Not set".
- **Exempt from "required":** users with `supportOfUserId` set, and users with `status = 'DELETED'`.
- **Full numbers:** never in a list, search result, tile, notification, export, log line, error message or audit-log view. Every API response carries the masked form, except `POST /api/v1/users/[userId]/mobile/reveal`.
- **Sign-in failures:** always the same message, `Wrong email/mobile or password.`, with the same work done whether or not the account exists.
- **Hidden sign-in address for people without email:** `<users.id>@no-email.flowhrms.invalid`. It is never displayed, returned by an API or emailed, and `users.email` stays null.
- **Audit event names:**
  - `user.mobile_revealed`: metadata `{ screen }`, never the number.
  - `user.mobile_change_requested`, `user.mobile_change_decided`, `user.mobile_changed`.
  - `user.password_reset_link_created`: never the link.
  - `user.password_reset_by_sms`.
  - `employee.invite_whatsapp_sent`.
- **New permission:** `employees.mobile_change.approve`, granted by default to system roles OWNER, SUPER_ADMIN, ADMIN, HR, MANAGER, TEAM_LEADER in every company (migration), and in `lib/catalog.ts` for new companies.
- **Expiry and limits:**
  - admin reset link: 24 h, single use;
  - SMS code: 6 digits, 10 min, max 5 tries, works only when `SMS_RESET_ENABLED=on` and the MSG91 settings are present.
- **Lock bypass:** the only code allowed to change `users.phone` on an existing row is `withMobileChangeAllowance` (Task 2). Callers: approval (Task 7), closing and purge (Task 9), and the Flowacord maintenance script (Task 2).
- **Process:**
  - no pushes, merges or live database commands;
  - commits are local on `users/mobile-number` with identity `flowacord <flowacord1@gmail.com>`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
  - never print `.env` values.
- **Copy style:** plain, short, sentence case. Owner's words for new labels:
  - "Show"
  - "Request number change"
  - "Reset password"
  - "Send invitation on WhatsApp"

## Review Focus

1. **A mobile typed in odd ways at sign-in** ("98765 43210", "+91-98765-43210", "09876543210", "919876543210") signs in the same person. A 10-digit number starting 1–5 is treated as not-a-mobile and still gets the same generic failure. → Task 1 test `parseSignInIdentifier normalises messy input`, Task 5 test `signs in by messy mobile`.
2. **A person in two companies** where one company approves and the other has not decided yet: the number must NOT change until both approve. Leaving the undecided company releases its vote. → Task 7 tests `waits for every company` and `leaving a company drops its vote`.
3. **The new number gets taken by someone else between raise and approve:** approval must refuse with a clear message and leave the old number. → Task 7 test `refuses at approval if the number was taken meanwhile`.
4. **Old phone-app builds** (versionCode ≤ 4) send `email` to `/api/v1/auth/sign-in` and `phone` to `PUT /api/v1/account`. Sign-in must still work, and the phone field must be ignored, not cause an error. → Task 5 test `accepts legacy email field`, Task 3 test `PUT ignores phone`.
5. **A closed account's number** must be reusable at once by a new invite, and its change history must show only masked numbers after erasure. → Task 9 tests `closing frees the number` and `purge masks change history`.

---

## File map

New:
- `packages/validation/src/mobile.ts`: `maskMobile`, `parseSignInIdentifier`, `MOBILE_COUNTRIES`.
- `apps/web/src/lib/users/mobile-lock.ts`: `withMobileChangeAllowance`.
- `apps/web/src/lib/users/mobile-reveal.ts`: `canRevealMobile` (pure), `revealMobile` (server).
- `apps/web/src/lib/users/mobile-change/policy.ts`: pure rules.
- `apps/web/src/lib/users/mobile-change/actions.ts`: raise and decide.
- `apps/web/src/lib/auth/sign-in-identifier.ts`: `resolveSignInAddress`, `hiddenSignInAddress`.
- `apps/web/src/lib/auth/password-reset.ts`: admin link and SMS code.
- `apps/web/src/components/forms/MobileInput.tsx`: country picker plus number field.
- `apps/web/src/components/users/MaskedMobile.tsx`: masked number plus optional Show.
- `apps/mobile/components/ui/MobileInput.tsx`, `apps/mobile/components/ui/MaskedMobile.tsx`.
- `apps/web/scripts/mobile-precheck.ts`, `apps/web/scripts/mobile-maintenance.ts`.
- Migration `prisma/migrations/20261206120000_mobile_identity/migration.sql`.

Modified: listed per task.

---

### Task 1: Shared mobile helpers

**Files:**
- Create: `packages/validation/src/mobile.ts`; export it from `packages/validation/src/index.ts`
- Test: `apps/web/src/tests/mobile-format.test.ts`

**Interfaces:**
- Produces:
  - `maskMobile(phone: string | null | undefined): string`
  - `parseSignInIdentifier(input: string): { kind: "mobile"; phone: string } | { kind: "email"; email: string } | { kind: "invalid" }`
  - `MOBILE_COUNTRIES: ReadonlyArray<{ iso: string; dial: string; flag: string; name: string; enabled: boolean }>`, with India `{ iso: "IN", dial: "+91", flag: "🇮🇳", name: "India", enabled: true }` first; the others have `enabled: false`.
  - Uses the existing `normaliseIndianMobile` from `primitives.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
import { maskMobile, parseSignInIdentifier, MOBILE_COUNTRIES } from "@flowhrms/validation";
describe("maskMobile", () => {
  it("masks all but the last two digits", () => expect(maskMobile("+919876543245")).toBe("+91 XXXXXXXX45"));
  it("says Not set for nothing", () => { expect(maskMobile(null)).toBe("Not set"); expect(maskMobile("")).toBe("Not set"); });
  it("never echoes malformed input", () => expect(maskMobile("12345")).toBe("Not set"));
});
describe("parseSignInIdentifier", () => {
  it("normalises messy input", () => {
    for (const s of ["9876543210", "98765 43210", "+91-98765-43210", "09876543210", "919876543210", " +91 9876543210 "])
      expect(parseSignInIdentifier(s)).toEqual({ kind: "mobile", phone: "+919876543210" });
  });
  it("treats emails as emails, lower-cased", () => expect(parseSignInIdentifier(" A@B.in ")).toEqual({ kind: "email", email: "a@b.in" }));
  it("rejects non-mobiles", () => { expect(parseSignInIdentifier("1234567890").kind).toBe("invalid"); expect(parseSignInIdentifier("").kind).toBe("invalid"); });
});
it("only India is enabled", () => expect(MOBILE_COUNTRIES.filter((c) => c.enabled).map((c) => c.iso)).toEqual(["IN"]));
```

- [ ] **Step 2: Run** `cd apps/web && npx vitest run src/tests/mobile-format.test.ts`. Expected: FAIL (exports missing).
- [ ] **Step 3: Implement** `mobile.ts`. `MOBILE_COUNTRIES` lists IN plus at least AE, US, GB, NP, BD (disabled), each with its emoji flag.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Mobile: shared mask, sign-in identifier parsing and country list"`.

### Task 2: Database rules, lock and new tables

**Files:**
- Modify: `prisma/schema.prisma`
  - new `enum MobileChangeStatus { PENDING APPROVED REJECTED CANCELLED }`;
  - new `model MobileChangeRequest` (table `mobile_change_requests`): `id, userId, oldPhone, newPhone, reason, requestedById, status, decidedById?, decidedAt?, decisionNote?, createdAt, updatedAt`;
  - new `model MobileChangeVote` (table `mobile_change_votes`): `id, requestId, tenantId, decision MobileChangeStatus @default(PENDING), decidedById?, decidedAt?, note?`, unique `(requestId, tenantId)`;
  - `ActionRequestKind` gets `MOBILE_CHANGE`;
  - new `enum PasswordResetKind { LINK SMS_CODE }`;
  - new `model PasswordReset` (table `password_resets`): `id, userId, kind, tokenHash @unique, expiresAt, attempts Int @default(0), usedAt?, createdById?, createdAt`.
- Create: migration `prisma/migrations/20261206120000_mobile_identity/migration.sql`
- Create: `apps/web/src/lib/users/mobile-lock.ts`
- Create: `apps/web/scripts/mobile-precheck.ts`, `apps/web/scripts/mobile-maintenance.ts`; add npm scripts `mobile-precheck` and `mobile-maintenance` in `apps/web/package.json`, same style as `delete-tenant`.
- Modify: `apps/web/src/lib/catalog.ts` (permission `employees.mobile_change.approve`, "Approve mobile number changes", isSensitive true, on the six roles); `apps/web/scripts/setup-rls.ts` (RLS on the three new tables, same pattern as the others).
- Test: `apps/web/src/tests/mobile-lock-integration.test.ts`

**Interfaces:**
- Produces:
  - `withMobileChangeAllowance<T>(tx: Prisma.TransactionClient, reason: string, fn: () => Promise<T>): Promise<T>`. It runs `SELECT set_config('flowhrms.mobile_change', $reason, true)` on `tx`, then `fn`.
  - Table and model names above. Later tasks use `db.mobileChangeRequest`, `db.mobileChangeVote` and `db.passwordReset`.

Migration SQL must contain:
- the format CHECK `users_phone_format`: `phone IS NULL OR phone ~ '^\+91[6-9][0-9]{9}$'`;
- the presence CHECK `users_phone_required`: `phone IS NOT NULL OR "supportOfUserId" IS NOT NULL OR status = 'DELETED'`;
- function `users_phone_lock()`, with trigger `BEFORE UPDATE OF phone ON users FOR EACH ROW WHEN (OLD.phone IS DISTINCT FROM NEW.phone)`. It raises `'mobile number is locked'` unless `coalesce(current_setting('flowhrms.mobile_change', true), '') <> ''`;
- the permission insert and role grants, copying the `fieldvisits.view` pattern in `20260929090000_field_visits/migration.sql`;
- the new enums and tables, with indexes on `mobile_change_requests(userId, status)` and `password_resets(userId)`.

- [ ] **Step 1: Write the failing integration test** (skips without DB env, as the other `*-integration.test.ts` files do):
  - `refuses a direct phone update`: `db.user.update({ phone: <other valid> })` rejects with `/mobile number is locked/`;
  - `allows it inside withMobileChangeAllowance`;
  - `refuses a malformed phone` (`+9112345`);
  - `refuses null phone for a normal user`, `allows null for a support identity`.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run --project integration src/tests/mobile-lock-integration.test.ts`. Expected: FAIL, or SKIPPED when there is no local DB. If skipped, note it in the report and make sure `npx prisma validate` passes.
- [ ] **Step 3: Write the schema, migration, `mobile-lock.ts`, catalog and RLS changes.** Run `npx prisma generate`.
- [ ] **Step 4: Write the scripts.**
  - `mobile-precheck.ts` (read-only) prints the count of rows that break `users_phone_format` or `users_phone_required` and lists their ids (no numbers). It exits 1 if any are found.
  - `mobile-maintenance.ts --user <id> --phone <+91…> --reason "<text>" --confirm` changes one number inside `withMobileChangeAllowance("maintenance:<reason>")` and writes audit `user.mobile_changed` with `actorType: "PLATFORM"`. Without `--confirm` it is a dry run.
- [ ] **Step 5: Run** the test again, plus `npx tsc --noEmit` in apps/web. Expected: PASS (or SKIPPED) and tsc clean.
- [ ] **Step 6: Commit** `"Mobile: database rules, lock trigger, change-request and reset tables, permission"`.

### Task 3: Mask every user mobile on the server and screens

**Files:**
- Modify:
  - `apps/web/src/app/api/v1/employees/route.ts` (GET returns `maskMobile(m.user.phone)`; delete the `"+91 98290 11223"` fallback; POST response masked);
  - `apps/web/src/app/api/v1/account/route.ts` (GET `phone: maskMobile(...)`, no `"+91 (Not set)"`; PUT ignores any `phone` field, no error, and stops updating phone);
  - `apps/web/src/app/api/v1/attendance/today/route.ts` (roster masked);
  - `apps/web/src/app/(admin)/admin/employees/page.tsx` (cards and contact column masked; search by digits still works);
  - `apps/web/src/app/(admin)/admin/employees/[membershipId]/EmployeeForm.tsx` (phone field renders `<MaskedMobile>`);
  - `apps/web/src/app/(platform)/platform/page.tsx` (replace `phoneText` with `maskMobile`);
  - `apps/web/src/app/(platform)/platform/companies/[id]/page.tsx`;
  - `apps/web/src/app/print/id-cards/page.tsx` and `apps/web/src/app/(admin)/admin/settings/id-card/page.tsx` (pass the masked number);
  - `apps/web/src/app/api/v1/auth/sign-up/route.ts` (response `user.mobile` masked).
- Create: `apps/web/src/components/users/MaskedMobile.tsx`, showing the masked text only in this task. Task 4 adds Show.
- Test: `apps/web/src/tests/mobile-masking.test.ts`

**Interfaces:**
- Consumes: `maskMobile` (Task 1).
- Produces: `<MaskedMobile masked: string; userId?: string; screen?: string; canShow?: boolean />`. Task 4 adds behaviour for `canShow`.

- [ ] **Step 1: Write failing tests.** Call the route handlers with mocked db and session, as existing route tests do (see `src/tests/invites.test.ts` for mocking style):
  - `employees GET never returns a full number` (every `phone` matches `/^\+91 X{8}\d{2}$|^Not set$/`);
  - `employees GET returns Not set, not a made-up number, for no phone`;
  - `account GET masks`;
  - `PUT ignores phone` (the body with `phone` succeeds, and `db.user.update` is called without `phone`);
  - `attendance roster masks`.
- [ ] **Step 2: Run** `npx vitest run src/tests/mobile-masking.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the edits in the file list. Run `rg -n "\.phone\b" apps/web/src --glob '!**/tests/**'` and confirm every remaining read either masks the value, only compares it, or is the reveal/approval/sign-in code from later tasks.
- [ ] **Step 4: Run** the test, then the whole unit suite `npx vitest run --project unit`. Expected: PASS. Fix any older test that asserted a full number, by asserting the masked form.
- [ ] **Step 5: Commit** `"Mobile: masked everywhere on the server and web screens; drop made-up and placeholder numbers"`.

### Task 4: Show button (audited reveal)

**Files:**
- Create: `apps/web/src/lib/users/mobile-reveal.ts`; route `apps/web/src/app/api/v1/users/[userId]/mobile/reveal/route.ts` (POST, body `{ screen: "employee" | "account" | "platform" }`, returns `{ phone }`).
- Modify: `MaskedMobile.tsx` (Show button → fetch → shows the full number for 30 s **[call]**, then masks again); `EmployeeForm.tsx`, `(employee)/account/page.tsx`, `platform/companies/[id]/page.tsx` (pass `canShow`, worked out on the server with `canRevealMobile`).
- Test: `apps/web/src/tests/mobile-reveal.test.ts`

**Interfaces:**
- Consumes: `recordScope`/`canSee` from `lib/authz/scope.ts`, `loadRecordScope` from `lib/authz/record-scope.ts`, `recordAuditEvent` from `lib/audit.ts`.
- Produces:
  - `canRevealMobile(input: { viewer: { userId: string; roleKey: string; isPlatformAdmin: boolean }; targetUserId: string; screen: "employee" | "account" | "platform"; inReportingLine: boolean; sameCompany: boolean }): boolean`. The rules (§5):
    - account: viewer = target;
    - platform: isPlatformAdmin;
    - employee: sameCompany AND (role in OWNER/SUPER_ADMIN/ADMIN/HR, OR role in MANAGER/TEAM_LEADER AND inReportingLine).
  - `revealMobile(session: AppSession, targetUserId: string, screen): Promise<{ ok: true; phone: string } | { ok: false; error: string }>`. It writes audit `user.mobile_revealed` with `entityType "user"`, `entityId target`, `metadata { screen }`.

- [ ] **Step 1: Write failing tests:**
  - a table test of `canRevealMobile` covering every role × screen × inReportingLine. EMPLOYEE and VIEWER never on "employee"; MANAGER outside their line false; HR in another company false;
  - `revealMobile writes an audit event without the number` (the mocked `recordAuditEvent` arg has no digits of the phone in `metadata`);
  - `refuses and does not audit when not allowed`.
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement** the policy, the server function, the route (rate-limit 30/min per user via `checkRateLimit`, action `mobile-reveal`) and the UI.
- [ ] **Step 4: Run** the tests and `npx tsc --noEmit`. Expected PASS.
- [ ] **Step 5: Commit** `"Mobile: audited Show button on employee, account and platform pages"`.

### Task 5: Sign in with email or mobile

**Files:**
- Create: `apps/web/src/lib/auth/sign-in-identifier.ts`; web server action `signInAction` in `apps/web/src/app/(auth)/sign-in/actions.ts`.
- Modify: `SignInForm.tsx` (one field labelled "Email or mobile number"; calls `signInAction` instead of the browser Supabase client; keeps the current `next` redirect, workspace pick and `lib/signup/left-over-sign-in.ts` handling); `apps/web/src/app/api/v1/auth/sign-in/route.ts` (accepts `identifier`, falls back to `email`).
- Test: `apps/web/src/tests/sign-in-identifier.test.ts`

**Interfaces:**
- Consumes: `parseSignInIdentifier` (Task 1), `createSupabaseServerClient` (`lib/supabase/server.ts`), `getSupabaseAdmin` (`lib/supabase/admin.ts`), `checkRateLimit`.
- Produces:
  - `hiddenSignInAddress(userId: string): string` → `${userId}@no-email.flowhrms.invalid`;
  - `isHiddenSignInAddress(email: string): boolean`;
  - `resolveSignInAddress(identifier: string): Promise<string | null>`:
    - email → the email;
    - mobile → find `users` by phone (status ≠ DELETED), then read that user's Supabase sign-in email (`admin.auth.admin.getUserById(authUserId)`);
    - otherwise null;
  - `signInAction(input: { identifier: string; password: string; next?: string }): Promise<{ ok: true; redirectTo: string } | { ok: false; error: "Wrong email/mobile or password." | "Too many attempts. Try again in a few minutes." }>`.

- [ ] **Step 1: Write failing tests** (mocked Supabase and db):
  - `signs in by mobile` (resolves the hidden or real address and calls `signInWithPassword` with it);
  - `signs in by messy mobile`;
  - `signs in by email`;
  - `unknown mobile and wrong password give the identical result` (same error string; `signInWithPassword` is called in both cases, with a dummy address `nobody@no-email.flowhrms.invalid` for unknown, so the work is equal);
  - `accepts legacy email field` on the API route;
  - `rate-limits per identifier and per IP` (10 per 10 min per identifier, 30 per 10 min per IP, action `sign-in`).
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, `npx tsc --noEmit`, and the existing `auth-identity-boundary-integration`/`workspace-switching-integration` tests. Expected PASS (or SKIPPED for integration).
- [ ] **Step 5: Commit** `"Sign-in: email or mobile plus password, on the web and the phone API"`.

### Task 6: People without email: sign-in account and WhatsApp invitation

**Files:**
- Modify:
  - `apps/web/src/lib/invites/actions.ts`: when there is no email, create the Supabase user with `email: hiddenSignInAddress(user.id)`, `email_confirm: true` and a random password. The `users` row is created first inside the transaction, then the auth user, then `authUserId` is set. If the auth call fails, the transaction rolls back. Create an `EmployeeInvite` with `channel: "LINK"`, `sentToEmail: null`. Resend works for LINK invitations.
  - `apps/web/src/lib/invites/accept.ts`: if the membership's user has `authUserId` null, create the hidden-address sign-in at accept time.
  - `InvitePanel.tsx` and `ExpiredInvites.tsx`: show "Send invitation on WhatsApp" for LINK invitations, using `whatsappInviteUrl`, and write audit `employee.invite_whatsapp_sent` when pressed (server action).
  - The email-change feature, if a person later gets an email: out of scope. Leave a `// TODO(mobile-identity)` comment only where the existing email-add code would need to swap the hidden address, and list it in the report.
- Test: extend `apps/web/src/tests/invites.test.ts` and `invites-whatsapp.test.ts`

**Interfaces:**
- Consumes: `hiddenSignInAddress` (Task 5), `generateInviteToken`/`inviteUrl`/`whatsappInviteUrl` (existing).
- Produces: `sendInviteOnWhatsAppAction(membershipId: string): Promise<{ ok: true; url: string } | { ok: false; error: string }>` in `lib/invites/actions.ts`.

- [ ] **Step 1: Write failing tests:**
  - `invite without email creates a hidden-address sign-in and a LINK invitation`;
  - `the hidden address is never returned by the action`;
  - `accept creates a sign-in when missing`;
  - `sendInviteOnWhatsAppAction returns a wa.me link with the full number and audits without it`.
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the invites tests and tsc. Expected PASS.
- [ ] **Step 5: Commit** `"Invites: sign-in accounts and WhatsApp invitations for people without email"`.

### Task 7: Number-change requests (rules and server)

**Files:**
- Create: `apps/web/src/lib/users/mobile-change/policy.ts`, `apps/web/src/lib/users/mobile-change/actions.ts`
- Modify: `apps/web/src/lib/actions/kinds.ts` (add `MOBILE_CHANGE`, label "Review number change", module `"CORE"` or the module the `EMPLOYEE_INVITE` kind uses); `apps/web/src/lib/actions/audience.ts` (`MOBILE_CHANGE: "employees.mobile_change.approve"`); `apps/web/src/lib/authz/approvals.ts` (Managers and Team Leaders may decide only inside their reporting line, via `decisionScopeRefusal`).
- Test: `apps/web/src/tests/mobile-change.test.ts`

**Interfaces:**
- Consumes: `withMobileChangeAllowance` (Task 2), `raiseActionRequest`/`resolveActionRequest` (`lib/actions/service.ts`), `indianMobileE164` (packages/validation), `maskMobile`, `recordAuditEvent`.
- Produces:
  - `mobileChangeRefusal(input: { actorUserId: string; targetUserId: string; actorRoleKey: string; actorInReportingLine: boolean; hasOpenRequest: boolean; newPhone: string; currentPhone: string | null; newPhoneTaken: boolean }): string | null`. Wording:
    - "That isn't a valid Indian mobile number."
    - "That is already this person's number."
    - "This number is already in use."
    - "There is already a request waiting for this person."
    - "You can't request a change for this person."
  - `raiseMobileChangeAction(input: { targetUserId: string; newPhone: string; reason: string }): Promise<{ ok: true; requestId: string } | { ok: false; error: string }>`.
    - The reason is required, 5–300 characters.
    - Creates one `MobileChangeRequest`, plus one `MobileChangeVote` and one `ActionRequest` (kind `MOBILE_CHANGE`, `actorUserId` = raiser, `aboutMembershipId` = target's membership there) for **each** active membership of the target.
    - When a company's audience comes back empty (sole Owner, or a lone Admin), it creates a platform item instead: the vote's `tenantId` stays, and a Flowacord platform list shows it (Task 8).
    - Audit `user.mobile_change_requested`, with masked old and new numbers in `metadata`.
  - `decideMobileChangeAction(input: { requestId: string; tenantId: string; decision: "APPROVED" | "REJECTED"; note?: string }): Promise<{ ok: true; final: boolean } | { ok: false; error: string }>`.
    - Rejecting needs a note.
    - Any rejection rejects the request and cancels the other votes and tiles.
    - When the last vote is approved:
      - re-check `newPhoneTaken`;
      - then, in one transaction with `withMobileChangeAllowance("request:<id>")`, update `users.phone`, mark the request APPROVED and withdraw pending invitation links for the target;
      - audit `user.mobile_changed`. The stored row has full old and new in `before`/`after`; any screen showing it must mask (Task 8);
      - notify the person: "Your mobile number was changed to +91 XXXXXXXX45".
    - Platform admins decide platform items through the same function, with `tenantId` of the vote.
  - `dropMobileChangeVotesFor(userId: string, tenantId: string, tx)`: called when a membership is deactivated (find the existing leaving code `lib/employees/leaving.ts` `applyLeaving` and call it there). It cancels that vote, finalises the request if all remaining votes are approved, and cancels the request if no votes remain.

- [ ] **Step 1: Write failing tests:**
  - a table test of `mobileChangeRefusal`;
  - `raise by the person creates one vote and tile per company`;
  - `the raiser and the person are never in the audience`;
  - `waits for every company` (one approval of two → number unchanged);
  - `approves when all companies approve` (number changed via the allowance, audit written, notification sent);
  - `any rejection rejects and cancels the rest`;
  - `refuses at approval if the number was taken meanwhile`;
  - `leaving a company drops its vote`;
  - `sole owner's request goes to Flowacord`.
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, the whole unit suite and tsc. Expected PASS.
- [ ] **Step 5: Commit** `"Mobile: change requests with per-company approval, audit and notification"`.

### Task 8: Number-change screens (web)

**Files:**
- Modify:
  - `(employee)/account/page.tsx`: masked number + Show + "Request number change" form (MobileInput + reason);
  - `admin/employees/[membershipId]` page: "Request number change" for people who may raise (policy from Task 7);
  - the approval tile UI that renders action kinds: the `MOBILE_CHANGE` tile shows the masked old → masked new number and the reason, with Approve and Reject (Reject asks for a note);
  - the activity-log view: masks numbers in `user.mobile_changed` before/after.
- Create:
  - `apps/web/src/components/forms/MobileInput.tsx`: a country select from `MOBILE_COUNTRIES` (flag, name, dial; disabled ones greyed out with "Coming later") plus a 10-digit field. Its value is E.164.
  - Platform page `apps/web/src/app/(platform)/platform/mobile-changes/page.tsx`, listing platform items with Approve/Reject; add a nav link "Mobile changes".
- Test: `apps/web/src/tests/mobile-input.test.ts`, covering the pure value helper `mobileInputValue(dial: string, digits: string): string | null`, exported from MobileInput's sibling `mobile-input-value.ts`.

- [ ] **Step 1: Write the failing test** for `mobileInputValue` ("+91", "98765 43210" → "+919876543210"; "+971" → null; "12345" → null).
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement** the component, the helper and the screens.
- [ ] **Step 4: Run** the test and tsc. Then start the dev server (`.claude/launch.json` in the main folder has the config; run from this worktree with the main folder's env as in handbook §7) and check, on the sample company: the account page masks, Show works, the request form submits, and a tile appears for an approver. Take screenshots.
- [ ] **Step 5: Commit** `"Mobile: request, approve and Show screens on the web; country picker"`.

### Task 9: Closing frees the number; erasure masks history

**Files:**
- Modify: `apps/web/src/lib/privacy/account-closure.ts`
  - `closeAccount`: inside its transaction, wrap a `users.phone = null` update in `withMobileChangeAllowance("closing")`, cancel pending `MobileChangeRequest`s for the user, and add `phoneReleased: true` and the masked number to the `account.closed` audit metadata.
  - `purgeClosedAccounts`: wrap its phone clear in `withMobileChangeAllowance("purge")`. Rewrite `oldPhone`/`newPhone` in the user's `mobile_change_requests` to `maskMobile(...)`, and the `before`/`after` phone values in their `user.mobile_changed` audit rows to masked.
- Test: extend `apps/web/src/tests/account-closure.test.ts`

- [ ] **Step 1: Write failing tests:** `closing frees the number` (the update is called with `phone: null` under the allowance; a later invite with the same number passes the duplicate check); `closing cancels pending number changes`; `purge masks change history`.
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the closure tests, `account-deletion.test.ts`, and tsc. Expected PASS.
- [ ] **Step 5: Commit** `"Accounts: closing frees the mobile at once; erasure masks number history"`.

### Task 10: Password reset: admin WhatsApp link and SMS code (switched off)

**Files:**
- Create: `apps/web/src/lib/auth/password-reset.ts`; reset page support for our token, `apps/web/src/app/(auth)/reset/page.tsx` accepting `?t=<token>` alongside today's Supabase flow.
- Modify:
  - `admin/employees/[membershipId]` page: "Reset password" button (WhatsApp link opens, as invites do);
  - `ForgotPasswordForm.tsx`: "Email or mobile number". An email follows today's flow. A mobile with SMS on sends a code and shows the code + new password step; with SMS off, it shows "Ask your company's admin or HR to send you a reset link on WhatsApp." The reply is identical whether or not the number exists;
  - `apps/web/src/lib/sms/msg91.ts`: reuse its send function, adding a template param `SMS_RESET_TEMPLATE_ID` if needed.
- Test: `apps/web/src/tests/password-reset.test.ts`

**Interfaces:**
- Consumes: `PasswordReset` model (Task 2), `generateInviteToken`/`hashInviteToken` style (reuse `lib/invites/token.ts` helpers or a same-shape local one), `emailChangeRefusal`-style rank rule from `lib/invites/policy.ts`, `whatsappInviteUrl`-style builder (`lib/invites/whatsapp.ts`; add `whatsappResetUrl(phone, url)` there), `getSupabaseAdmin`.
- Produces:
  - `adminResetRefusal(input: { actorUserId: string; targetUserId: string; actorRoleKey: string; targetRoleKey: string }): string | null`. Never self; never someone of higher rank; only OWNER/SUPER_ADMIN/ADMIN/HR.
  - `createAdminResetLinkAction(membershipId: string): Promise<{ ok: true; whatsappUrl: string; emailed: boolean } | { ok: false; error: string }>`. 24 h single-use link; emailed too when the person has a real email; audit `user.password_reset_link_created`.
  - `completeResetAction(input: { token: string; password: string }): Promise<{ ok: true } | { ok: false; error: string }>`. Sets the password with `admin.auth.admin.updateUserById` and marks the reset used.
  - `smsResetEnabled(): boolean`, i.e. `process.env.SMS_RESET_ENABLED === "on"` and the MSG91 settings are present.
  - `requestSmsResetAction(identifier: string): Promise<{ ok: true; next: "code" | "ask-admin" }>`. It never reveals existence, and is rate-limited (3 per 15 min per identifier, 10 per 15 min per IP).
  - `completeSmsResetAction(input: { identifier: string; code: string; password: string }): Promise<{ ok: true } | { ok: false; error: string }>`. 10 min expiry, 5 tries, then the code is burnt. Audit `user.password_reset_by_sms`.

- [ ] **Step 1: Write failing tests:**
  - a table test of `adminResetRefusal`;
  - `link is single use and expires after 24 h`;
  - `audit never contains the link`;
  - `SMS off → ask-admin for known and unknown numbers alike`;
  - `SMS on → code sent only for known numbers, same reply either way`;
  - `fifth wrong code burns it`.
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests and tsc. Expected PASS.
- [ ] **Step 5: Commit** `"Password reset: admin WhatsApp link, and SMS code built but switched off"`.

### Task 11: Required mobile at sign-up and invite, with the country picker

**Files:**
- Modify: `StartTrialForm.tsx` (MobileInput, required; email still required); `lib/signup/actions.ts` and `api/v1/auth/sign-up/route.ts` (mobile required; `packages/validation/src/signup.ts` makes the field required); `InviteEmployeeForm.tsx` (MobileInput); `api/v1/employees/route.ts` POST (mobile required, already in practice; confirm with the validation schema).
- Test: extend the existing sign-up validation tests (`rg -l "signup" apps/web/src/tests` to find them)

- [ ] **Step 1: Write failing tests:** `sign-up refuses a missing mobile`; `sign-up refuses a taken mobile with "already registered, please sign in"`.
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests and tsc. Expected PASS.
- [ ] **Step 5: Commit** `"Sign-up and invite: mobile required, entered with the country picker"`.

### Task 12: Phone app

**Files:**
- Create: `apps/mobile/components/ui/MobileInput.tsx`, `apps/mobile/components/ui/MaskedMobile.tsx` (same behaviour as the web ones; reveal calls `POST /api/v1/users/[userId]/mobile/reveal`).
- Modify:
  - `apps/mobile/app/login.tsx`: sign-in field "Email or mobile number", sending `identifier`; sign-up mobile via MobileInput;
  - `apps/mobile/app/(tabs)/profile.tsx`: masked + Show; remove the phone edit and the `"+91 (Not set)"` logic; add "Request number change";
  - `apps/mobile/components/ui/EmployeeCard.tsx`: masked; call/WhatsApp only after Show and only if allowed. Add the server-computed `canShowMobile: boolean` to the employees GET items in `api/v1/employees/route.ts`;
  - `apps/mobile/app/(tabs)/employees.tsx`: add form MobileInput; search sends the query to the server, no local phone matching;
  - `apps/mobile/app/(tabs)/attendance.tsx`: roster masked;
  - a forgot-password screen (`apps/mobile/app/forgot-password.tsx`), calling new thin API routes `POST /api/v1/auth/forgot-password` and `POST /api/v1/auth/reset-with-code`, which wrap the Task 10 actions;
  - the approvals screen: render `MOBILE_CHANGE` tiles (masked old → new, reason, Approve/Reject with note), via new `POST /api/v1/mobile-changes/[requestId]/decide` and `POST /api/v1/mobile-changes` (raise) routes wrapping the Task 7 actions;
  - `apps/mobile/lib/api-service.ts`: the new calls.
- Test: `apps/web/src/tests/mobile-api-routes.test.ts`, covering the new thin routes (auth required, delegate to actions, no full numbers).

- [ ] **Step 1: Write failing tests** for the new routes.
- [ ] **Step 2: Run.** Expected FAIL.
- [ ] **Step 3: Implement** the routes and the app screens. No new native modules (emoji flags only), so this can ship by OTA.
- [ ] **Step 4: Run** the route tests, `cd apps/mobile && npx tsc --noEmit`, and the web tsc. Expected PASS.
- [ ] **Step 5: Commit** `"Phone app: mobile sign-in, masked numbers with Show, change requests, forgot password"`.

### Task 13: Seeds, sample data, fixtures and final check

**Files:**
- Modify: `prisma/seed.ts`, `apps/web/src/tests/integration-fixtures.ts`, `apps/web/scripts/sample-data.ts` (every invented person gets a number from `+9170000000NN`, matching the live sample block, unique within the run); `apps/web/src/lib/platform/support-actions.ts` (confirm the support identity is created without a phone and stays exempt; add a comment pointing at the CHECK).
- Test: the whole suite.

- [ ] **Step 1: Run** `rg -n "user\.create|user\.upsert|tx\.user\.create" apps/web/src apps/web/scripts prisma/seed.ts` and make sure every creation of a non-support user sets `phone`.
- [ ] **Step 2: Run** `npm test` (repo root), `npx tsc --noEmit` in apps/web and apps/mobile, and `npm run lint -w @flowhrms/web`. Expected: all pass, with no new lint errors.
- [ ] **Step 3: Commit** `"Mobile: seeds, sample data and fixtures give every person a number"`.
