# Open items after the mobile-number release — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. One task per implementer.

**Goal:** Close the five items the owner listed on 05-12-2026 ("fix all the things"), on one branch, one PR.

**Branch:** `fix/open-items` in worktree `C:\dev\FlowHRMS-mobile`, from flowacord `main` `908fe68`.

**Owner's decisions (05-12-2026, verbatim choices):**
- Custom roles: **rank from their permissions**: a custom role ranks like the highest built-in role whose permissions it fully covers; never above Admin, never equal to Owner.
- Adding an email for mobile-only users: **the person themselves, verified**: in My account (web and app) they enter an email; a confirmation link is sent to it; only after they open it does it become their email and a sign-in option.
- Staging logins file: removed from the repo (done, `9fe7a35`). Passwords can't be changed from this PC (no staging credentials); the owner and Rishabh handle that.
- Release: one PR; the owner approves and merges.

## Global constraints

- Commit as `flowacord <flowacord1@gmail.com>`; every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No pushes, no merges, no live or staging database commands, no `prisma migrate` against any real database. Tests run offline: `cd apps/web && npx vitest run --project unit` (integration tests skip, there's no local DB).
- **Avoid migrations.** If a task truly needs a schema change, stop and report NEEDS_CONTEXT instead of adding one.
- Read `node_modules/next/dist/docs/` before writing Next.js code (AGENTS.md: this Next.js has breaking changes).
- Mobile numbers never reach logs or error messages: use `logFailure(where, err)` (`apps/web/src/lib/security/log-failure.ts`). Show numbers masked (`maskMobile`).
- User-facing copy: plain, short, no jargon, no tracking wording. Use they/them.
- The repo is PUBLIC: no real names, emails or numbers in code, tests or docs. Use made-up data (`sampleMobile`, `@example.com`).
- Web and phone app stay in step: what a person can do on the web, they can do in the app (owner's standing rule).
- Before finishing: `npx tsc --noEmit -p apps/web` and `npx tsc --noEmit -p apps/mobile` clean, the unit tests pass, and eslint has no errors on changed files.

---

### Task 1: Custom roles rank from their permissions

Today `privilegeRank(roleKey)` (`apps/web/src/lib/catalog.ts`) gives any key not in `PRIVILEGE_RANK` rank 0, so a company's custom role (`Role.isSystem = false`) can't grant, manage or reset anyone, whatever permissions it holds. About 30 call sites pass only a role key.

- A custom role's rank = the rank of the highest built-in role (VIEWER/EMPLOYEE 0, TEAM_LEADER 1, MANAGER/HR 2, ADMIN 3) whose **default catalog permission set** (the seeded template, not a company's edited copy) is fully contained in the custom role's permissions. **Cap 3 (Admin)**: a custom role never reaches SUPER_ADMIN (4) or OWNER (5). Built-in roles keep their fixed ranks.
- Every rank comparison (granting a role, managing or resetting someone, approvals, designations, mobile-change policy, access-levels, …) must use the real rank for custom roles. Find every `privilegeRank(` caller and route it through one function that knows the role's permissions. Load what's needed without an N+1 per list row.
- Show it where an owner edits a custom role: one plain line, e.g. "Ranks like: Manager — based on its permissions."
- Tests: a custom role with exactly MANAGER's default permissions ranks 2; with ADMIN's plus more ranks 3 (capped); with a subset of TEAM_LEADER's ranks 0; a company-edited built-in role keeps its fixed rank; at least one real caller (e.g. granting a role, or admin reset) now allows a custom Admin-like role.

### Task 2: Add an email, confirmed by link (web + app)

People who joined with only a mobile have a hidden sign-in address `<id>@no-email.flowhrms.invalid` (look for the existing helper that recognises it). They need a way to add a real email.

- **Who:** only the signed-in person, for their own account, and only while they have no real email (the hidden address). Not admins.
- **Web:** My account (`apps/web/src/app/(employee)/account/`). **App:** the profile/account screen (`apps/mobile`). The same flow on both, through the API (`/api/v1/account` or a new `/api/v1/account/email` route).
- **Flow:** they enter an email → validate format; refuse one already used by any user (generic message, don't reveal who) → send a confirmation link to that address with the existing mail sender (find how password-reset links are emailed) → opening the link (a web page; works without being signed in) sets `users.email` AND the Supabase Auth user's email (`admin.auth.admin.updateUserById(authUserId, { email, email_confirm: true })`), then records an audit event. Show "Check your inbox" until then.
- **No migration:** make the link a signed, expiring token (HMAC-SHA256 over user id + email + expiry, 24 h), keyed from an existing server secret with a purpose label (e.g. HMAC(SUPABASE_SECRET_KEY, "email-confirm-v1")). Compare in constant time. Re-check at confirm time that the person still has the hidden address and the email is still free.
- Rate limit: at most 5 confirmation emails per person per hour (reuse the project's limiter).
- After it's confirmed, they can sign in with that email too (sign-in already accepts email or mobile).
- Tests: token round-trip, expiry, tampering, wrong purpose; refusal for someone who already has a real email; refusal of an email in use (no detail leaked); confirm updates both the user row and the auth user (mocked admin), plus an audit event; rate limit.

### Task 3: WhatsApp invite from the phone app

The website's add-employee form (`apps/web/src/app/(admin)/admin/employees/new/InviteEmployeeForm.tsx`) can invite by WhatsApp (a link the admin sends). The phone app's add-employee form (`apps/mobile/app/(tabs)/employees.tsx`) can't.

- Give the app the same choice the web has, with the same rules and wording, using `POST /api/v1/employees` (extend it if the web's server action supports something the API doesn't). After a WhatsApp invite, open WhatsApp with the message, like the app's "Reset password" already does (`Linking.openURL(res.whatsappUrl)`, with the same "Couldn't open WhatsApp" toast).
- Also let the app re-send an invite by WhatsApp for an INVITED person, if the web has that (check `InvitePanel.tsx`, `ExpiredInvites.tsx`).
- Tests: the API returns the WhatsApp link for a WhatsApp invite and refuses it for viewers without the permission; existing email invites unchanged.

### Task 4: Overtime follow-ups

Read the overtime ledger first: `C:\dev\FlowHRMS-overtime\.superpowers\sdd\2026-12-05-overtime\progress.md` (rulings and the parked findings), and the spec `docs/superpowers/specs/2026-12-05-overtime-design.md`.

1. **Privacy:** after the automatic check-out, if the person leaves, comes back and THEN starts overtime, the location points from the trip away are still kept. Apply the same "stop at the first two consecutive outside points" cut to the after-hours points BEFORE the overtime start.
2. **Race:** approving while the overtime finishes, then a database error, can leave an APPROVED request with null minutes, which blocks payroll for good. Self-heal it: wherever settle runs, fill the minutes of an approved request whose punch is closed and whose minutes are null.
3. **"Late time made up" note:** the spec's note for hours-mode days, on web and phone, where the spec puts it.

- Tests for each, using the existing overtime test patterns.

---

## Final review

A whole-branch review on the most capable model after all tasks, then one fix wave.
