# FlowHRMS — Project Handbook

> **READ THIS WHOLE FILE BEFORE CHANGING ANYTHING.**
> Four duties for every person, computer and AI session:
> 1. **Read** this file at the start of every session.
> 2. **Update** it in the same commit as every change (§10 change log line at minimum).
> 3. **Add what you learned** (§7 gotchas, §11 your machine's section).
> 4. **Pull before you start, push when you finish** (§9).
>
> Last full rewrite: 09-10-2026, Ankit's Windows PC (Claude Code). Dates: `DD-MM-YYYY`. Times: IST (UTC+5:30).
> Money: ₹, whole rupees in payroll. Locale: `en-IN`.

## 1. What the project is

FlowHRMS by Flowacord is a multi-tenant HR SaaS for Indian small and medium businesses: attendance with
location at check-in, leave, tasks with photo proof, payroll inputs, expenses, field visits, performance
points, and DPDP-compliant consent. It is live at https://hrms.flowacord.com on self-serve 30-day trials.
Users: **Flowacord** (platform admins who run the service), **company owners/admins/HR/managers** (the
admin area), and their **employees** (a phone-first area). Formerly "Sudarshan Task Force" (STF); renamed
14-09-2026.

```
 Employee phone / admin desktop (browser, installable PWA)
        │ HTTPS
        ▼
 hrms.flowacord.com — AWS EC2 (ap-south-1, nginx) since 03/04-12-2026, Node 22, Next.js 16 standalone server
   proxy.ts (is anyone signed in?) → route group layouts → requireSession / checkAccess
   → Server Actions in apps/web/src/lib/**/actions.ts → Prisma (lib/db.ts) → audit_events
        │                │                 │                  │
        ▼                ▼                 ▼                  ▼
 Supabase FLOWACORD   SMTP mailbox     Google Maps JS +    Razorpay checkout +
 Postgres 17 + Auth   (invites, codes, Routes API          /api/razorpay/webhook
 + Storage (4 private crash alerts)    (field visits)      (keys not set yet)
 buckets)
 Expo app (apps/mobile) ──► /api/v1/* — LIVE since 12-10; since 26-10 resolveApiAuth applies the web's rules (§5, §6.1)
 Expo app + web ──uploads──► Cloudinary (photos, task proof, documents) — private since 26-10, server-signed short-lived links (§5)
 GitHub flowacord/flowHRMS main ──manual "FLOWHRMS Production Deployment" workflow (~5–6 min)──► AWS EC2 ──► live
 Office PC ──npm run backup──► G:\My Drive\FlowHRMS-Backups (encrypted; not started yet)
```

## 2. Owner rules — ALWAYS follow

The owner is Ankit (GitHub `ankitkedia24`). Rishabh (`RishabhPandeyRP`) develops in the same repo.

**Process**
1. Pull, resolve, then push. Owner, 29-09-2026: *"Always pull from repo, check for conflicts, resolve everything then only push."* Reason: Rishabh pushes to the same repo, and a push was rejected on 29-09.
2. Work on a branch; main stays untouched. Owner: *"do the development work on a different branch always so that main is not disturbed."* Name branches `<area>/<short-name>`, e.g. `platform/support-login`.
3. **Nothing reaches main without the owner's explicit OK for that piece of work** (owner, 09-10-2026). Main is what gets deployed (since 04-12-2026 by the manual AWS workflow, §3). Owner, 14-10-2026: *"Do not make any code changes without asking me."* Ask before every code or repo change, however small; reading is always fine. Every push names its remote explicitly (`git push flowacord …`) and happens only after the owner's OK.
4. Plan before any new feature. Owner: *"if you develop any new feature then ask me before developing, start with you whole fix plan first."* Every phase starts only when the owner says so (`docs/md/IMPLEMENTATION_PHASES.md`).
5. Since 04-12-2026 the one repo is **flowacord/flowHRMS** (remote `flowacord`); push main there. Owner: *"from now on all the code deployed here"*. `ankit` and `origin` are no longer pushed. Never force-push main, never rebase shared history.
6. After every change, commit or repo sync, report: the local path, the branch and commit id, and the GitHub links (flowacord/flowHRMS since 04-12-2026). Owner, 07-10-2026: *"always give me the link of the repo where you update, local and GitHub both."* Owner, 14-10-2026 ("very important"): keep this handbook updated with each session's chats and important updates, so a session on any other computer understands the whole project and its edge cases from this file alone.
7. Keep Rishabh's monorepo layout (`apps/web`, `apps/mobile`, `packages/*`). Don't merge or rewrite his branches without asking.
8. Docs before code (`docs/md/PRODUCT-CONSTITUTION.md` §8). Record material decisions in `DECISIONS.md`, which is append-only.

**Safety**
9. Secrets never leave their files. Owner: *"Do not expose or print database credentials anywhere in logs, commits, screenshots, or documentation."* *"Don't send me the password or connection string."* Name a variable, never its value.
10. `apps/web/.env.local` points at the **LIVE production database**. Diagnostics against it are read-only. Integration tests write there and must clean up. Never run `sample-data`, `create-tenant`, `delete-tenant` or `publish-notices` "just to test".
11. Test and demo **only** in `demo-co` ("Demo Trading Co. (placeholder)") and `sunrise-traders-sample` ("Sunrise Traders (sample)"). **Note 05-12-2026:** `demo-co` was deleted on the owner's decision, so `sunrise-traders-sample` is the only test company until the owner names another. Every other company is a real customer. As of 30-09-2026: GROUP G, FX & Float, Amit Book Depot (×2), Kamal sattu. The owner said there is more to protect; list still to come (§5).
12. Never sign in, type a password, accept Terms/consent, or confirm a legal attestation on the owner's behalf. Ask the owner to do it.
13. Brand: *"DO NOT alter or overwrite the original brand asset folder"* (`C:\Users\ankit\OneDrive\Desktop\Flowacord Brandassets\Flowacord`) and *"Do NOT redesign, recreate, approximate, or invent the Flowacord logo or brand identity."*
14. *"no do not add as collaborator"*: don't add GitHub collaborators or change repo access. Exception the owner asked for on 04-12-2026: FLOWACORD1 invited (write) to flowacord/flowHRMS and accepted, so this PC can push.
15. Suspending a company or ending a trial always needs the code emailed to info@flowacord.com. Owner: *"not even me"* (D-PL-01).
16. Flowacord support changes are always recorded as "Flowacord support", never as a company's own person. A real company opens for support only after its owner accepts the v3 Terms (D-PL-03).
17. Legal text: any wording change is a new `version`, reviewed by the lawyer, published with the bridge (§7).
18. Never delete `audit_events` or `consent_records`. Never let a test issue a real invoice number.
19. Location only at check-in, check-out and field-visit taps, never in the background. That is the published promise until the owner decides otherwise.
20. No statutory payroll formulas (PF/ESI/PT/TDS); FlowHRMS does not certify compliance (D-P3-01).
21. The Supabase database password gets rotated at the end of the project (owner's plan), not before.

**Style**
22. Plain English in the UI and in reports, no jargon. Indian formats: ₹, `en-IN`, IST.
23. Commit messages: one plain sentence saying what changes for people ("Let …", "Stop …"), with the reason in the body. Merges are titled "Merge: …". AI sessions add their tool's `Co-Authored-By` trailer.

**Business conventions**
- Plans: CORE ₹1,499/month (25 employees included, +₹49 each extra), PRO ₹2,999 (50, +₹59), BUSINESS ₹6,999 (100, +₹49). A year costs 10 months (D-PR-01).
- Modules aren't tiered yet. Trials and every plan get the Starter set: Employees, Attendance, Leave, Daily reporting, Notifications (D-PR-02). Paying never removes a module (D-PR-03).
- Trial: 30 days; on day 31 the company pauses and its data is kept. Paid plans get 7 days' grace after `paidUntil`, then pause.
- Billing: 18% GST tax invoice, number format `FH/<fy>/<5 digits>`, Razorpay, no auto-renew.
- Only the Owner may decide or settle their own approval request (leave, attendance, expense claim, task proof).
- Contacts: support help@flowacord.com, 8908888880. Codes and crash alerts go to info@flowacord.com.

## 3. Where everything lives

| Repo | Local path | GitHub | Role |
|---|---|---|---|
| **FlowHRMS** (main) | Ankit's PC: `C:\Users\ankit\OneDrive\Desktop\FlowHRMS` · Office PC: `C:\dev\FlowHRMS` | **https://github.com/flowacord/flowHRMS** (remote `flowacord`, since 04-12-2026; public). Old: ankitkedia24/FLOWHRMS (`ankit`), FLOWACORD1/FLOWHRMS (`origin`), no longer pushed | Everything: web, mobile, database schema, docs |
| SudarshanTaskForce (archive) | `C:\Users\ankit\OneDrive\Desktop\SudarshanTaskForce` | https://github.com/INETIAFLOW/STF, https://github.com/ankitkedia24/SudarshanTaskForce | Pre-rebrand STF, frozen at `5eb82c1`. Never work here. |

- **Push rules (04-12-2026):** push to `flowacord` only. The repo belongs to the GitHub user `flowacord` (no "1"); this PC pushes as collaborator FLOWACORD1 (remote URL `https://FLOWACORD1@github.com/flowacord/flowHRMS.git`). Local main tracks `flowacord/main`. Repo-local commit identity on the office PC: `flowacord` / flowacord1@gmail.com (owner, 04-12-2026). `ankit` and `origin` are old copies; don't push there. `hostinger` and `inetiaflow` in FlowHRMS are archive remotes; never push to them. Tags `pre-flowhrms-rebrand` (`5eb82c1`) and `pre-flowhrms-rebrand-deploy` are safety points.
- **AWS serves the live site** (Rishabh's EC2 server, set up early Dec 2026). hrms.flowacord.com no longer points at Hostinger: Hostinger still auto-builds `ankit` main and says "Completed", but nobody sees that copy (hPanel: "Domain isn't pointing to your site").
- **Live URLs:** https://hrms.flowacord.com · health `/api/health` (`{"status":"ok"}`) · operator area `/platform` · health/backups/crash log `/platform/system` · notices `/platform/notices` · Razorpay webhook `/api/razorpay/webhook`.

**How a deploy happens** (since 04-12-2026)
1. Owner OKs the merge → merge the branch into main (`--no-ff`) → `git push flowacord main`. A push does NOT deploy.
2. If the change has a migration or new notice text, apply them first (§6.7).
3. Run the workflow: github.com/flowacord/flowHRMS → Actions → **FLOWHRMS Production Deployment** → Run workflow → branch `main`, confirmation `confirm` (only with the owner's OK). It assumes an AWS role by OIDC and sends the SSM document `FLOWHRMS-Deploy` to the EC2 server with the commit id; `scripts/deploy-production.cjs` / `build-production.cjs` build a release (`npm run build`, standalone) and `start-production.cjs` runs it. Runs take ~5–6 min.
4. Check it finished: the run is green AND the behaviour you changed shows on the live site (curl a page and look for the changed text; `/api/health` says ok). Don't trust Hostinger's status any more.
5. Failed? Open the run's log in Actions. The server itself is Rishabh's; ask him for server-side logs.

**Database** — Supabase project **FLOWACORD**, ref `qmhvwnepdxrfreivevle` (verified from the `.env.local` host), ap-south-1, PostgreSQL 17.6, **PRODUCTION**.
- The app connects via the transaction pooler `aws-0-ap-south-1.pooler.supabase.com:6543` (`DATABASE_URL`). The CLI and scripts use the session pooler `:5432` (`DIRECT_URL`). Never use the direct host; Hostinger is IPv4-only.
- Migrations: `prisma/migrations` (33 so far, additive). Apply with root `npm run db:migrate` BEFORE pushing code that needs them, then `cd apps/web && npx tsx scripts/setup-rls.ts` (RLS on a hand-kept list of 63 tables, no permissive policy; the catalog tables `modules`, `features`, `permissions`, `module_dependencies` are not on it).
- **Tenant isolation is in the app, not the database** (checked 14-10-2026). There are no per-tenant RLS policies, and the app connects as the table owner, which bypasses RLS anyway. RLS only blocks Supabase's public REST API. Every query must filter by `session.tenant.id` itself; `lib/db.ts` adds no tenant filter (it only hides SUPPORT members).
- Storage buckets, all private: `task-proof`, `employee-documents`, `expense-receipts`, `company-media`. Set up with `npm run setup-storage --workspace=@flowhrms/web`.

**Machines**

| Machine | Role | Quirks |
|---|---|---|
| Ankit's Windows 11 PC | Owner's machine, Claude Code sessions, backups | Repo is in OneDrive. Node 22.22.3, npm 10.9.8, Git 2.51. PostgreSQL 17 installed (used by backup rehearsal). Docker installed but not running. `gh` CLI not installed. Google Drive at `G:\My Drive`. ~12 GB disk free. Timezone IST. |
| Office PC (Windows 11 Home) | Second owner machine, Claude Code desktop sessions from 14-10-2026 | Repo at `C:\dev\FlowHRMS` (not OneDrive). Node 24.16 (Hostinger uses 22), npm 11.13, Git 2.54, Git Credential Manager. `.env.local` sits in the repo ROOT, not `apps/web` (§7). Private notes, incl. the exported chat history, in `C:\dev\notes\` (never in the repo). |
| Rishabh's computer | Mobile app development | Details unknown (unverified). He should add his own §11 section. |
| AWS EC2 server (ap-south-1) | Serves production since early Dec 2026 (Rishabh set it up) | Ubuntu, nginx in front, Node 22. Releases under the SSM user's `flowhrms-releases/current`. Deployed only by the GitHub workflow (§3). Settings (env vars) live on the server; checklist of names in §7 (04-12-2026). |
| Hostinger build server | Old production host; still builds `ankit` main but the domain no longer points at it | Linux, Node 22, fresh clone each build. Its cron server may still call the scheduled jobs (§7, 06-11-2026). |

**Key IDs**
- Tenants: `demo-co` (placeholder test company); `sunrise-traders-sample`, id `14cb54d0-1e6f-40cd-b6aa-e6bc7ff056f7` (test company); `group-g`, id `adc8ab92-c152-4d7a-bb7d-65360946e94d` (real customer).
- Platform admin account: info@flowacord.com ("Flowacord Admin"), Owner of the sample company. Since 05-12-2026 it is the ONLY platform admin: Rishabh's second account ("CodeSchool Admin") lost platform access and was closed that day on the owner's decision (§5). Grant platform admin with `apps/web/scripts/grant-platform-admin.ts`; there is no UI for it.
- Google Cloud project **FlowHRMS, id `flowhrms-ea6d9`** (the Firebase project; `flowhrms` is NOT an id the account can open). Billing: free-trial account linked by the owner 04-12-2026 (do not press Upgrade without the owner). Maps SDK for iOS enabled; key "FlowHRMS iPhone maps" restricted to iOS bundle `com.flowhrms.app` + Maps SDK for iOS only, stored in EAS as `GOOGLE_MAPS_IOS_API_KEY` (production + preview, Sensitive). No Android Maps key yet (`ota-flags.json` androidMaps false). Mobile bundle id `com.flowhrms.app`.

## 4. Project structure

```
FlowHRMS/                     npm-workspaces monorepo (apps/*, packages/*)
├─ PROJECT-HANDBOOK.md        this file
├─ package.json               root scripts: build, dev, dev:mobile, db:migrate, db:seed, test, typecheck
├─ prisma/                    schema.prisma (65 models, 43 enums), migrations/, seed.ts (catalog + demo-co)
├─ prisma.config.ts           Prisma CLI: env from apps/web/.env.local, DIRECT_URL, client → apps/web/src/generated
├─ scripts/mirror-web-build.mjs  copies the web build to root .next + .next/standalone/server.js for Hostinger
├─ DECISIONS.md               append-only decision log (D-P1-01 … D-PL-03)
├─ DEPLOY.md / OPERATIONS.md  go-live runbook (§3b Hostinger) / running it (backups, support, suspension)
├─ docs/md/                   living specs (modules, roles, pricing, DPDP, phases); docs/STF-* = historical
├─ packages/types, packages/validation   shared TS types and zod schemas (used by mobile)
├─ apps/mobile/               Expo SDK 57 + expo-router app (scaffold on main; real work on feature/Mobile_App)
└─ apps/web/                  the live Next.js 16 app (@flowhrms/web)
   ├─ .env.local              LIVE secrets + production DB (git-ignored; never print)
   ├─ next.config.ts          output standalone, outputFileTracingRoot = repo root, no-cache headers on HTML
   ├─ scripts/                npm scripts: sample-data, create-tenant, delete-tenant, reissue-invite,
   │                          publish-notices, setup-storage, backup, backup-rehearse, backup-open; setup-rls.ts
   └─ src/
      ├─ proxy.ts             Next 16 "proxy" (was middleware): session refresh, PUBLIC_PATHS
      ├─ instrumentation.ts   production crash capture → lib/platform/errors.ts
      ├─ app/                 (home) (marketing) (legal) (auth) (employee) (admin)/admin (platform)/platform,
      │                       consent, trial-ended, subscription, api/health, api/razorpay/webhook
      ├─ lib/                 domain logic + server actions: authz, auth, platform, billing, consent, payroll,
      │                       attendance, leave, tasks, expenses, field-visits, performance, actions, offline…
      ├─ components/          UI by domain; components/ui = design-system primitives
      └─ tests/               87 vitest files; the 24 *-integration.test.ts hit the LIVE DB, the rest run offline
```

| Task | Command (run in `C:\Users\ankit\OneDrive\Desktop\FlowHRMS`) |
|---|---|
| Dev server (web) | `npm run dev` (port 3000). Claude's preview config "flowhrms" uses port 3100; it lives, uncommitted, in `SudarshanTaskForce/.claude/launch.json`. |
| Dev server (mobile) | `npm run dev:mobile` (Expo); `npm run dev:mobile:tunnel` for a phone on another network |
| Typecheck | `npm run typecheck --workspace=@flowhrms/web` (mobile: `--workspace=@flowhrms/mobile`) |
| Tests | `npm test --workspace=@flowhrms/web`: unit + integration (integration runs one file at a time, against the LIVE DB) |
| Lint | `cd apps/web && npx eslint src scripts` (2 known React-compiler notices are expected) |
| Production build | `npm run build` at the root. Stop the dev server and delete `apps/web/.next/dev` first. |
| Prisma client | `npx prisma generate` at the root; restart the dev server afterwards |

**Does NOT work:** `npx tsx` on scripts that import server code (use the npm scripts, run in `apps/web` or with `--workspace=@flowhrms/web`). `npm run tokens` from the root (web workspace only). The dev fixture session never writes audit rows or shows action tiles.

## 5. Current state (06-12-2026)

**Mobile number as identity, 05-12-2026: MERGED and LIVE (PR #11, main `896b164`, live migration applied, phone OTA published, owner's OK for each step)**
- Where: https://github.com/flowacord/flowHRMS/pull/11 (branch `users/mobile-number`, 28 commits on `dfc29a0`, head `6daa554`), merged by the owner 05-12-2026 14:38. Built with subagent-driven development in worktree `C:\dev\FlowHRMS-mobile` (Office PC). Spec `docs/superpowers/specs/2026-12-05-mobile-number-design.md`, plan `docs/superpowers/plans/2026-12-05-mobile-number.md` (both on main now).
- What it does (web and phone):
  - sign-in with **email or mobile number** plus password (`lib/auth/sign-in-identifier.ts`, all sign-ins go through the server; failures padded to ~700–800 ms; a Supabase 429/timeout shows "too many attempts");
  - the mobile is **required, unique, India only (+91, 10 digits starting 6–9) and locked**. Sign-up, invite, add employee and the platform's new-company form all need it. Someone with no email gets a hidden sign-in address `<id>@no-email.flowhrms.invalid` that is never shown;
  - numbers are **masked everywhere** (`+91 XXXXXXXX45`, or "Not set"). A **Show** button appears only for the person themselves and for roles allowed to see the team's numbers (managers, team leads and up); each Show is audited (`POST /api/v1/users/[userId]/mobile/reveal`). Searching employees by number only works for those roles (`canSearchByMobile`);
  - **number change requests**: a higher authority raises a change with a reason; every company the person belongs to approves on its own tile (action kind `MOBILE_CHANGE`); a full audit trail; at most 10 requests an hour per person. Changes waiting on Flowacord are decided on the web only (Platform → Mobile changes);
  - **password reset** both ways: forgot password by email link or SMS code, and an admin "reset password" for a joined member (refused for INVITED members).
- Database (migration `20261206120000_mobile_identity`, applied to live 05-12-2026 ~15:05 with the owner's OK, AFTER the deploy, see §7): CHECKs `users_phone_format` and `users_phone_required` (a number is required except for the Flowacord support identity and DELETED users), trigger `users_phone_lock` (refuses any number change unless the transaction calls `withMobileChangeAllowance(tx, reason, fn)`, `lib/users/mobile-lock.ts`), tables `mobile_change_requests`, `mobile_change_votes`, `password_resets` (RLS on, no policies). `npm run mobile-precheck` (apps/web, read-only) lists rows that would break the CHECKs; it found 0 on live before the migration.
- Checks: 2257 tests pass (255 integration tests skipped: no local DB, so the CHECKs and trigger were first exercised on live), web + mobile tsc clean, lint 0 errors; every task reviewed plus a final whole-branch review and its fix wave.
- Release, 05-12-2026: merged → auto-deploy run 47531678336 (release `release-896b164-20261205143852156`) → migration applied → phone OTA (update group `c453817d-7a5f-46ee-beb1-4ecaf862f154`, channel production, runtime 1.0.0, Android versionCode 5+) → Supabase Auth rate limits raised by the owner (sign-ins 300 and token refreshes 600 per 5 minutes per IP; no `over_request_rate_limit` in the Auth logs). Between 14:38 and ~15:05 the screens that use the new tables failed (admin employee page, My account, the app's profile, forgot/reset password, number changes, removing an employee, closing an account).
- Follow-ups merged and live 05-12-2026 (PR #12, main `908fe68`, deploy run 47544642787, release `release-908fe68-20261205165356222`): sign-in/support wording "email or mobile number"; the deploy migration guard (§7); the OTA script fixed (§7); **sign out everywhere** works (`endSessions` deletes the user's `auth.sessions` rows; refresh tokens cascade; checked read-only that role `postgres` may do it); **fuzzy number search** (`lib/users/mobile-search.ts`: any format, partial anywhere, the last two digits, and for 7+ digits one digit off; employees API + phone, admin employees page, platform page with 4+ digits).
- Open items merged and live 06-12-2026 (PR #13 `fix/open-items`, main `a83ad76`, deploy run 47553373538, the migration guard passed; no migration). The owner chose each answer on 05-12-2026. Plan: `docs/superpowers/plans/2026-12-05-open-items.md`.
  - **Custom roles rank from their permissions** (`lib/roles/rank.ts`). A company's own role ranks like the highest built-in role whose default catalog permissions it fully holds, capped at Admin (3). The role screens say "Ranks like: X — based on its permissions."
  - New rule: **you can't give or manage what you don't have** (`lacksRolePermissions`, `roleAboveActor`, `inviteRoleRefusal`; the Owner is exempt).
  - **Add an email, confirmed by a link**, on web My account and the app profile, for people with only the hidden address:
    - the link is a stateless HMAC token (key from `SUPABASE_SECRET_KEY` plus the purpose label `email-confirm-v1`, 24 h);
    - the public `/confirm-email` page changes nothing until its button is pressed;
    - `POST /api/v1/account/email` sends it, at most 5 an hour;
    - only ACTIVE people can confirm, and confirming sets `users.email` and the Supabase Auth email.
  - **WhatsApp invite in the phone app**: email is optional in the app's add form, and there's a "Send invitation on WhatsApp" button for invited people (`POST /api/v1/employees/[membershipId]/invite-whatsapp`, shared `lib/invites/whatsapp-service.ts`).
  - **Overtime follow-ups**: location points from a trip away before an overtime start are cut; settle fills the minutes of an approved request that has none, so payroll can't stay blocked; the "Late by N min — made up by working longer." note on hours-counted days.
  - **Security fix**: re-issuing an invite link follows the password-reset rank rule. Before, an HR user could get a working sign-in link for an invited Admin.
  - **Staging logins file removed** from the repo, and `*.local.txt` is git-ignored. It stays in git history. It held the live platform admin's email; the owner changed that password on 06-12-2026. Rishabh still has to change the staging logins.
  - The PR #13 phone screens went out in the 06-12-2026 OTA together with PR #14 (below).
- Sign-out white screen, 06-12-2026: PR #14 (`fix/signout-white-screen`, `4e74ad6`) merged as `4d9802d` (approved by `flowacord`). Phone only.
  - Cause: signing out navigated to `/login` twice at once, from the button and from the sign-in guard in `app/_layout.tsx` (§7).
  - Fix: Menu, Profile, My account, the consent notice and the session-expired path (`lib/api.ts`) now only clear the person, and the guard makes the one redirect.
  - Checked: tsc only, not tested on a device. The owner tests on the versionCode 6 store build.
- Release, 06-12-2026, from main `4d9802d`:
  - Phone OTA to channel `production` (update group `8bbe5871-fc1a-47dc-9ca2-9f51c75d44c4`, runtime 1.0.0, Android versionCode 5+): add-email row, WhatsApp invite, late-time note, sign-out fix.
  - Android store build versionCode 6 (EAS build `ea66a049-28b4-4c5e-a14b-648120978bc0`, AAB 81.5 MB) uploaded to Play Console Production as release "6 (1.0.0)", full rollout, all countries, and sent for Google review on 06-12-2026 (managed publishing off, so it goes live once approved). It replaces versionCode 4 (19-11-2026, no OTA support), which all 67 installs were on.
  - Play's only warning: no deobfuscation file (crash readability only).
- The owner's test phone showed the old "Work Email" sign-in on 06-12-2026, so it had none of the OTAs since 05-12. Once Google approves versionCode 6, update it from the Play Store; from then on it gets OTAs.
- No browser check of the signed-in screens on live by Claude (it must not type live logins).

**Users and mobile numbers, 05-12-2026 (live data tidied before the feature, owner's OK for each write)**
- Owner's goal: the mobile number becomes every user's identity: always filled, unique, never editable, and usable with no email (built, see above). Before the feature `users.phone` is optional and unique; `users.email` is optional, unique and is the only sign-in (Supabase email + password); `users.id` (uuid) is the key that 7 tables point at.
- Recommended then (and chosen): keep `users.id` as the primary key; make phone NOT NULL + UNIQUE + format `+91[6-9]` and 9 more digits, plus a database lock (trigger) with two exits only (purge erasure, an audited Flowacord support change); exempt the Flowacord support identity; add phone + password sign-in later. Code places that create or edit users: `app/api/v1/employees/route.ts`, `lib/invites/actions.ts`, `lib/platform/provision.ts`, `app/api/v1/auth/sign-up/route.ts`, `app/api/v1/account/route.ts` (phone edit) and the phone's `app/account.tsx`, `lib/platform/support-actions.ts`, `lib/privacy/account-closure.ts` (purge clears phone), `prisma/seed.ts`, `tests/integration-fixtures.ts`, `scripts/sample-data.ts`.
- Owner decisions (taken 05-12-2026): a locked column, not the primary key; a higher authority changes a number through an approved, audited request; phone sign-in now; test accounts deleted and sample people given made-up numbers (next line).
- Later the same day, owner's OK: the 36 invented people in the sample company got made-up mobiles `+91 70000 000 01`–`36` (one audit record); 223 test accounts deleted (219 `@flowhrms-test.com`, 4 `@example.com`; their 5 account-setup records and 16 sign-ins; 14 consent records kept as the privacy policy promises; one audit record); then all 64 old unlinked test sign-ins in Supabase Auth deleted. After that only the Flowacord support login and closed accounts had no number.
- Found and done 05-12-2026: every real account now has a mobile. Of 263 users without one, only a handful were real people; the rest are test or sample data. Done with the owner's OK: mobiles added to the real accounts (the owner's logins, the platform admin, Rishabh, and one customer owner); Rishabh's remaining login added to FLOWACORD as an Employee; the INTERNAL test company Demo Trading Co. (`demo-co`) deleted; Rishabh's second login ("CodeSchool Admin") had platform access removed and was closed (erasure due about 5 Mar 2027) and its number moved to his remaining login; an empty INTERNAL company of the owner's and its one login deleted, its number moved to another of the owner's logins. Each write has an audit event. Names, emails and numbers are in the private notes only (`C:\dev\notes\FlowHRMS-users-export-2026-12-05.xlsx`), never in this public file.
- Left by the owner's decision: Demo Trading Co.'s photos in Cloudinary (folder `flowhrms/<its id>/` and any pre-26-Oct per-membership folders). Supabase Storage had nothing for either deleted company.

**Overtime system built 05-12-2026: MERGED and LIVE (PR #10, main `dfc29a0`, web deployed and phone OTA published, owner's OK)**
- Where: merged into flowacord `main` as `dfc29a0` via https://github.com/flowacord/flowHRMS/pull/10 (branch `attendance/overtime`, 23 commits plus a merge of flowacord/main `24f092f`, head `56fb830`; approved by `flowacord`). Built in worktree `C:\dev\FlowHRMS-overtime` on the Office PC. Spec `docs/superpowers/specs/2026-12-05-overtime-design.md`, plan `docs/superpowers/plans/2026-12-05-overtime.md` (both on the branch).
- What it does (web and phone):
  - automatic check-out at the person's own shift end, plus a company "last check-out time" (the cut-off) after which everyone is checked out;
  - an Overtime switch, plus settings for the minimum overtime, the reminder delay, the rate per hour and the outside-area alert, with per-person rate overrides;
  - checking in again after the automatic check-out starts overtime. It needs the person inside the work area, and it sends a request to their reporting manager, department head, HR and owners. The first decision wins, and only approved overtime counts;
  - the after-hours watch. The phone keeps recording after the automatic check-out while the person stays inside the area, and stops when they leave or at the cut-off. A reminder push goes out after the set delay;
  - overtime minutes are split into inside, outside and no-location. The approver sets the paid minutes, which default to the inside minutes;
  - "How a day is counted": by shift, or by hours. Hours mode means a full day = the shift length, late arrivals made up are not late, and short days are marked Short;
  - time spent outside the area during the normal shift is flagged to admins above the limit;
  - payroll pays approved overtime as an "Overtime" earning (internal key `approved_overtime`). Undecided or still-running overtime blocks payroll Approve.
- Screens:
  - web: Attendance → Overtime (queue, month summary, CSV), "My overtime" on the employee page, and "Team overtime" on /attendance for approvers without admin access;
  - phone: the Overtime screen (Mine / Team / Summary), "Start overtime" on the home tab and the attendance tab, and the settings card in Attendance rules.
- Live DB, 05-12-2026, owner's OK: migration `20261205120000_overtime` applied (additive only: `PunchKind`/`OvertimeStatus` enums, `attendance_punches.kind` default REGULAR, `tenant_memberships.overtimeRatePerHour`, table `overtime_requests`, action kind `OVERTIME_REQUEST`), and `setup-rls.ts` run (RLS on 76 of 76 tables). Since the `dfc29a0` deploy the live app uses them.
- Checks: 1772 web unit tests pass, and web and mobile tsc are clean. Each of the 12 tasks was reviewed, plus a final whole-branch review whose 9 findings were fixed and re-reviewed. No browser check yet. The phone code is checked by tsc only.
- **Open before merging (the owner decides):**
  1. Privacy: after the automatic check-out, if someone leaves, comes back and THEN starts overtime, the location points of the trip away are still kept. The recommended fix applies the same "stop at the first two outside points" cut to the points before the overtime start.
  2. A rare race (approve while it finishes, then a database error) can leave an approved request with no minutes, which blocks payroll for good. The recommended fix is a one-line self-heal.
  3. The spec's "late time made up" note on hours-mode days is not built on web or phone.
  4. Done 05-12-2026: merged (PR #10), web deployed automatically (GitHub Actions run 47480761050, release `release-dfc29a0-20261205045057926`, `/api/v1/overtime` answers 401 not 404), phone OTA published to channel `production` (update group `dfdd9328-0ffc-405f-83b8-d1718cdb2649`, runtime 1.0.0, Android versionCode 5+ only). Items 1–3 shipped as known follow-ups (owner chose to merge without them). No browser check with a test company on live yet (owner's to do; Claude must not type live logins).
- Rulings made for the owner during the build: see §7 (05-12-2026 lines). Among them, settings refuse a last check-out time that falls inside any shift, so companies with both day and night shifts can't set one until per-shift cut-offs exist.
- **Security, found 05-12-2026:** commit `51175a1` (Rishabh) added `staging-logins.local.txt` (emails, passwords, roles) to the PUBLIC repo flowacord/flowHRMS. Remove it and change those passwords. Deleting it doesn't remove it from git history.

**Security fix merged 26-10-2026 (owner's OK) — main `1a402f3` on both remotes**
- Branch `security/mobile-hardening` was built on Rishabh's `feature/Mobile_App` (`9414fb0`), fixed in `319781b`, and merged with `--no-ff`. `9414fb0` itself was not on main before this merge; its 4 `20261017*` migrations were already applied on the live DB (checked read-only 26-10).
- Owner's decisions (26-10): keep Cloudinary but make files private; repair Rishabh's live-DB tests, don't replace them; delete the risky scripts. NOT chosen: bringing back the forgot-password link, limiting new companies.
- What changed:
  - every `/api/v1` route applies the web's rules (permissions, team scope, approvals, rank, modules, consent, paused companies; §6.1);
  - Cloudinary uploads are private and signed only by the server. The mobile code no longer holds any Cloudinary credential;
  - DPDP consent is recorded on every company-creation path (web `/onboarding`, mobile sign-up, mobile "create company");
  - invites work again for new people;
  - the rate limiter hashes its keys and refuses when it can't check, and sign-in also has a per-account limit;
  - the 5 risky scripts are deleted;
  - mobile task proof reads no GPS.
- Checks before the merge: web and mobile typecheck clean, ESLint 0 errors, 1042 unit tests in 63 files pass, root build ok. Integration tests were NOT run, because they would hit the live DB.
- **Still to do (owner):**
  1. **Rotate the Cloudinary API secret** and put the new value in the server env. The old one is in public git history.
  2. Apply migration `20261026120000_rate_limit_entries_and_rls` (`npm run db:migrate`), then run `setup-rls.ts`. The build does NOT run migrations. Until then RLS stays OFF on `rate_limit_entries` and `identity_provisioning_operations` (found 26-10). The app works either way, because that table already exists.
  3. Ship a mobile app update. Installed builds sign uploads on the phone, so they stop uploading once the secret is rotated.
- **Left open (owner decides):**
  - 10 wrong passwords in 15 minutes locks that account, so someone can lock out another person on purpose;
  - the department screens need `settings.manage`, so the Admin and HR templates get "not allowed";
  - the mobile billing route returns a made-up order id;
  - old vault documents uploaded without a person's id stay unreadable;
  - mobile punch and today dates use UTC (this was already the case before);
  - the invite form asks for a password even when the person is already signed in;
  - 5 older integration test files still delete audit rows (rule 18).
- Details, with files and lines, are in the private notes on the office PC (`C:\dev\notes\security-findings-2026-10-14.md`).

**Mobile session fix merged 26-10-2026 (owner's OK) — main `8bc3e1b` on both remotes**
- Bug: the app stored the sign-in token but never sent it. The server fell back to the sign-in cookie the phone kept, so after a sign-up or sign-out the app acted as the previous account. Seen as "no active membership in this tenant" when adding an employee to a company just created.
- Fix (`06e3962`):
  - the app sends its own Bearer token on every request, and sends no request that needs a session when it has none;
  - a 401 opens Sign in;
  - sign-in and sign-up adopt the server's session, which now includes the refresh token;
  - sign-out clears this phone only.
- After the update, everyone signs in once more. Not yet tested on a phone.
- Mobile fixes still to do (Rishabh's area, owner OK needed):
  - "Forgot password" in the app is fake (shows "sent", sends nothing);
  - "Share company invite link" shows a made-up link;
  - after "Add employee" the app shows "invitation generated" even when it is held;
  - no "confirm your email" banner or resend in the app (only on the web);
  - app sign-ups get a made-up New Delhi address;
  - Expo SDK 57 → 58 (current Expo Go refuses SDK 57).

**History: the open security issues as recorded 16-10-2026 (fixed by the merge above unless listed as still open)**
- **How the code got there.** All of it reached `ankit` main by direct pushes from Rishabh, without the owner's OK, and went live:
  - 12-10-2026: `feature/Mobile_App` (28 commits, 08–12 Oct) as a fast-forward to `7f0feba`;
  - 14–15 Oct: 7 more commits, main now `3c78282`.
  - `origin` (FLOWACORD1) main was held at `c804bf8` on purpose. On 26-10 it was fast-forwarded to `1a402f3` along with `ankit` main (§11, 26-10).
- **12-10 state (`7f0feba`):** `/api/v1/*` checked no sign-in at all and trusted caller-supplied identity. The mobile sign-in route had demo logins.
- **Fixed by Rishabh 14–15 Oct (`3c78282`), checked by reading the code 16-10-2026:**
  - every `/api/v1` handler now calls `resolveApiAuth` (`lib/auth/api-auth.ts`): a Supabase token, then an ACTIVE membership, with the company picked only among the caller's own;
  - the demo logins and the hard-coded fallback company are gone;
  - most lookups by id are limited to the caller's company.
- **Still open at `3c78282`:**
  - Role and permission checks in `/api/v1` are much looser than the web's. Ordinary members reach payroll, company-wide reports and other people's records. Approval rules (no self-approval, team scope) are not applied. Role assignment has no rank check.
  - `/api/v1` skips the web's gates: outstanding DPDP consent, trial ended or paused, switched-off modules.
  - The mobile consent route still writes consent records outside `lib/consent/record.ts`, which breaks the hash chain.
  - New self-serve company creation (`/onboarding`, `/api/v1/tenants`, `/api/v1/auth/sign-up`) records no DPDP consent and has no limit.
  - **A file-storage (Cloudinary) credential is committed in the mobile code.** It must be rotated in the Cloudinary console; deleting it from the code doesn't help, because it stays in git history. Uploaded files there are public links.
  - The three password scripts in `apps/web/scripts` are still in the repo; treat those passwords as leaked.
  - Rishabh's `docs/security/*.md` mark tests "Passed", but those test files don't exist. Treat the claims as unverified.
- A read-only DB check (14-10-2026) found that the "seed credentials" script WAS run on the live DB (01-10-2026). Its effect (platform admin + Owner of every company) was later undone. The platform-admin account that remained was Rishabh's own, which was intended (owner, 14-10-2026); it was closed on the owner's decision on 05-12-2026.
- **Owner's decision 14-10-2026: no code fix by us yet** ("2 is not allowed"). Superseded 26-10-2026, when the owner asked for the fix (above). Full details with file and line numbers are in the owner's private notes on the office PC (`C:\dev\notes\security-findings-2026-10-14.md`), not in this public repo.

**Since 09-10-2026:** `feature/Mobile_App` is merged (above), so the old priority 1 below ("review it before merging") is overtaken. Since 26-10 the mobile API is fixed; what remains is the owner's to-do list above.

**Works today (live):**
- Self-serve 30-day trial with DPDP consent. Invitations are held until the owner confirms their email.
- Attendance (location, shifts, branches), leave, tasks with proof, daily report, payroll runs (no statutory formulas).
- Expenses E0–E2, field visits P1–P5 (module off for every company as of 29-09-2026), performance and leaderboards, ID cards, branding.
- CORE/PRO/BUSINESS pricing; `/subscription` checkout (inactive until the Razorpay keys are set).
- Hardening batches 1–7: rank rules, team scope, file signing, payroll locks.
- Platform tools:
  - lockout codes;
  - crash emails, `/api/health`, `/platform/system`;
  - support login, live since 01-10-2026 with the v3 Terms, lawyer-approved;
  - all notices in force are marked legally reviewed.
- Last full check (01-10-2026): 1188 tests pass, build ok.

**Next, in priority order (owner-confirmed 09-10-2026):**
1. Rishabh's `feature/Mobile_App` branch. As of 06-10-2026 it is 6 commits ahead of main with about 20 `/api/v1/*` routes, and it edits `proxy.ts` and `scripts/mirror-web-build.mjs`, which the deploy depends on. Review it, test it, and merge only with the owner's OK.
2. Owner setup:
   - `BACKUP_PASSPHRASE` in `.env.local`, then the first `npm run backup` and `backup-rehearse`;
   - an UptimeRobot monitor on `/api/health`;
   - Razorpay keys, seller GSTIN, and the CA confirming SAC 997331.
3. Decide which modules go in CORE/PRO/BUSINESS (`docs/md/PLAN_ENTITLEMENT_MATRIX.md`).
4. Phase 2 feature parity. It needs a background job scheduler, and a decision on statutory payroll (reverses D-P3-01).

**Parked / blocked**
- Phase 1B billing engine: waits on owner decisions on proration and overrides.
- Phase 3 field workforce: waits on `docs/md/mobile/OPEN_DECISIONS.md` §1–5 and legal review.
- Sign-up OTP: paused by the owner.
- Hindi notice texts: waiting.
- Expenses E3/E4: not built.
- GROUP G support: waits until its owner accepts the v3 Terms.
- Stale docs to fix (§7, 09-10-2026 audit): README/SETUP (pre-monorepo paths), DEPLOY §3/§4 (Vercel), SECURITY-NOTES "Deferred" list, mobile docs that still plan Capacitor.

## 6. How things work

1. **Request path.** (`/api/v1/*` for the mobile app: `resolveApiAuth` in `lib/auth/api-auth.ts` checks the Supabase token, then an ACTIVE membership, and builds the same `AppSession` as the web. Its gates run in this order: consent (`CONSENT_REQUIRED`), paused (`WORKSPACE_PAUSED`), `requiredRole`, then `module` via `evaluateAccess` or `requiredPermission`. Routes may opt out with `allowConsentPending`, `allowPaused` or `requireTenant: false`. Routes then reuse `lib/authz/record-scope.ts` + `scope.ts` for team scope and `approvals.ts` for decisions. `isOwner` means the OWNER role only. The mobile app sends `CONSENT_REQUIRED` to `/consent` and `WORKSPACE_PAUSED` to `/subscription`.) `proxy.ts` refreshes the Supabase session (public paths skip it). Layouts and pages call `requireSession()` / `checkAccess()` in `lib/authz/guard.ts`. `getAppSession()` in `lib/auth/session.ts` resolves user → ACTIVE membership → tenant → role permissions. Mutations are Server Actions in `lib/<domain>/actions.ts` and write `audit_events` via `lib/audit.ts`.
2. **Access model.** `lib/catalog.ts` holds the modules, features, permissions and role templates (Owner, Super Admin, Admin, HR, Manager, Team Leader, Employee, Viewer). `lib/authz/entitlements.ts` and `flags.ts` give each company its modules; unbuilt features never count as on. `lib/authz/scope.ts` limits Manager, Team Leader and Viewer to their team. `lib/authz/approvals.ts` lets only the Owner decide their own requests.
3. **Consent (DPDP).** Texts live in `lib/consent/documents.ts` (versioned) → `npm run publish-notices` → `consent_notices`. `requireSession` sends anyone without current consent to `/consent`. Records are hash-chained (`chain.ts`, `record.ts`) and can't be deleted.
4. **Trial and billing.** `/start` → `lib/signup/actions.ts` → `provisionTenant` (`lib/platform/provision.ts`). Access state comes from `accessState()` in `lib/billing/pricing.ts`, and paused companies go to `/trial-ended`. Paying: `/subscription` → `lib/billing/actions.ts` → Razorpay → confirm or webhook → `lib/billing/activate.ts` (invoice + modules).
5. **Approvals queue.** `lib/actions/service.ts` raises a request, `lib/actions/audience.ts` picks the recipients, and `ActionQueueProvider.tsx` polls them into tiles. Same action whether decided from the tile or the screen.
6. **Offline.** `lib/offline/{queue,store,sync}.ts`: punches, field taps, leave and task proof are queued in the browser with their capture time. Transport failures retry up to 5 times; server refusals stop at once. Admin work is never queued.
7. **Migrations and notices go out first.** Order: `npm run db:migrate` → `setup-rls.ts` → `publish-notices` → push. Publishing retires old notice versions, so put the old versions back to PUBLISHED until the new build is live (`docs/md/SUPPORT-ACCESS.md` → Publishing).
8. **Platform controls.**
   - Lockout codes: `lib/platform/lockout-code.ts`.
   - Crash capture: `instrumentation.ts` → `lib/platform/errors.ts`.
   - Support login: the `fh_support` cookie → `lib/auth/support.ts`. The support person works as a hidden `SUPPORT` member, and `lib/db.ts` filters that member out of every membership read.
   - Backups: `apps/web/scripts/backup*.ts`.
9. **Field visits.** Four taps (`lib/field-visits/actions.ts`). Road distance is computed after the response with `after()` in `legs.ts` via the Google Routes API (`GOOGLE_MAPS_SERVER_KEY`). Monthly travel claims go into Expenses and are paid through payroll.
10. **No background jobs exist.** No cron and no queue. Anything scheduled needs Phase 2's job runner.

## 7. Lessons learned / gotchas

- 04-12-2026: Apple Developer account mid **individual → organization migration** has "membership benefits temporarily disabled": EAS's Apple login then fails with "Received an internal server error from Apple's App Store Connect / Developer Portal servers". Not an EAS bug; check developer.apple.com/account first.
- 04-12-2026: `eas build` uploads the WORKING FOLDER from the repo root, not the git commit, and ignores the global git ignore: untracked private files (`company-delete-dry-run.txt`, the security `.docx`, `.claude/settings.local.json`, store image folders, `.next`) were in the package. A root `.easignore` (= `.gitignore` + those, untracked, never committed) now keeps them out. Check with `npx eas-cli build:inspect --platform ios --profile production --stage archive --output <scratch dir>` before any build from a new machine.
- 04-12-2026: App Store Connect's new version page hides iPhone screenshots behind the "Header and Search Results" selector → "App Previews and Screenshots". The REQUIRED iPhone size is now 6.3" (1206 × 2622 or 1179 × 2556); 6.9" (1290 × 2796) is optional. Upload to Asset Library (+), then attach with "Browse Assets" in Media Manager. Dropping a screenshot on the Header box gives "File dimensions are invalid".
- 04-12-2026: Google Maps APIs refuse to enable on a project without a billing account, even though mobile map loads are free.
- 04-12-2026: iOS needs a reason line for every location/motion permission (missing = build rejected / crash). Owner: keep them to one short neutral line, no tracking or consent wording (`apps/mobile/app.json`).
- 18-08-2026: Behind Hostinger's proxy `request.url` is `https://0.0.0.0:3000`. Redirect with a plain `Response` and a RELATIVE `Location` (see `app/auth/sign-out/route.ts`).
- 23-08-2026: Verify production with plain URLs. Cache-busters hit origin and hide stale CDN copies. HTML must stay `must-revalidate`.
- 23-08-2026: A page for a disabled module returns HTTP 200 (the redirect travels inside the RSC stream). Check the body, not the status.
- 14-09-2026: `getAppSession()` needs an ACTIVE membership, even for platform admins.
- 29-09-2026: The monorepo move broke Hostinger ("No output directory", then "no standalone server"). Fixed with `output: "standalone"` + `outputFileTracingRoot` + `mirror-web-build.mjs`. A local build passing ≠ Hostinger passing.
- 29-09-2026: Publishing notices retires the old versions, and the live build then refuses sign-ups until it redeploys. Keep the old versions PUBLISHED until the new build is live.
- 29-09-2026: In `pg` scripts on this PC, Prisma `DateTime` prints 5h30m early (UTC read as IST). Set `types.setTypeParser(1114, …)`.
- 30-09-2026: Git worktrees inside the repo made the local build take 23 minutes. Remove them afterwards.
- 30-09-2026: `apps/web/.next/dev/types/validator.ts` half-written by OneDrive breaks the build. Stop the dev server and delete `.next/dev`.
- 30-09-2026: The scripts' `server-only` shim must point at the ROOT `node_modules` (`../../../node_modules/next/...`). Mobile's expo-router installs a real `server-only` that throws.
- 30-09-2026: Windows: a spawned `pg_ctl start` keeps the parent's pipes open. Use `stdio: "ignore"` and the `exit` event.
- 30-09-2026: Backup rehearsal: don't drop the fresh database's `public` schema, because the dump doesn't recreate it.
- 30-09-2026: Claude Code's Bash tool collapses `\\` and breaks `node -e` on apostrophes. Write scripts to files with the editor instead.
- 30-09-2026: Claude Code's safety check blocked a covert, unrecorded support login. The open variant was built instead.
- 01-10-2026: A Hostinger build failed in `next/font` with "Cannot read properties of null (reading '1')": Google gave the build server a font URL with no extension. Redeploy fixed it. Local builds hide this because fonts are cached in `.next/cache`.
- 01-10-2026: A consent record can be `GRANTED` or `UPDATED` (optional choices changed); both count as acceptance. Only `WITHDRAWN` doesn't.
- 01-10-2026: The built-in browser pane auto-cancels `window.confirm` (e.g. the "Mark reviewed" button). A background tab stays on "Loading" until it is brought to the front.
- Ongoing: deploys take ~5–6 min, sometimes much longer. Don't call a slow build failed before checking hPanel. Consecutive pushes may produce one build.
- Ongoing: `NEXT_PUBLIC_*` values are baked in at build time; changing them needs a rebuild. Server-only env changes need a restart or redeploy.
- 12-10-2026: Work reached `ankit` main by a direct push (fast-forward), skipping review, and went live within minutes. A push to `ankit` main IS a deploy. GitHub branch protection on `main` would stop this; it's the owner's call (rule 14: don't change repo access without asking).
- 14-10-2026: The `/api/v1/*` routes don't go through `requireSession`. Any new route must check the caller itself. Being listed in `PUBLIC_PATHS` means NO check at all, not "checked later".
- 04-12-2026: The employee notice's route box is forced to required in code (`lib/consent/asked.ts`), not in the published notice. Any new employee notice version MUST keep a `work_route` purpose, or every employee becomes permanently "outdated" (locked out).
- 04-12-2026: hrms.flowacord.com moved to AWS without the handbook knowing: `466effc` built "Completed" on Hostinger yet the live pages kept the old text for an hour. Public DNS showed an AWS address and an nginx server. Always confirm a release by the live content, never by a build status.
- 04-12-2026: The project moved to github.com/flowacord/flowHRMS. Its copy had stopped at `84e76fc` (29-11) plus Rishabh's AWS deploy scripts; `892aa77` merged the 37 newer commits in. The repo is PUBLIC (privacy decision open). FLOWACORD1 could not push (403) until invited as collaborator; ankitkedia24 has no access.
- 04-12-2026: Settings the AWS server needs (names only, never values): DATABASE_URL, DIRECT_URL, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY), NEXT_PUBLIC_SITE_URL, SMTP_HOST/PORT/USER/PASSWORD/FROM, CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET, NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME/API_KEY, NEXT_PUBLIC_GOOGLE_MAPS_API_KEY, GOOGLE_MAPS_SERVER_KEY, RAZORPAY_KEY_ID/KEY_SECRET/WEBHOOK_SECRET, MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID, UPSTASH_REDIS_REST_URL/TOKEN, EXPO_ACCESS_TOKEN, CRON_SECRET, PUSH_CRON_SECRET. Must NOT be set live: FLOWHRMS_DEV_FAKE_SESSION, FLOWHRMS_TEST_ALLOW_COMPANY_CREATE, ORPHAN_CLEANUP_DELETE. NEXT_PUBLIC_* are baked in at build time. The scheduled jobs (/api/cron/account-purge, /api/cron/orphan-files, /api/push/send) must be called by something now that Hostinger no longer serves the site; confirm with Rishabh.
- 04-12-2026: Next.js 16.4.3 stops `next build` once with a "known security vulnerability" notice when it detects a coding agent (lib/upgrade/nudge.js); servers and CI are not affected. `npm audit` lists 7 moderate Next.js advisories fixed in 16.5.0 (upgrade not done; owner's call).
- 14-10-2026: `git fetch origin` (private FLOWACORD1) fails with "Repository not found" until Git Credential Manager has signed in. Claude Code's shell can't show the sign-in prompt ("terminal prompts disabled"), so the owner runs the first `git fetch origin` in a normal terminal once.
- 14-10-2026: Office PC keeps `.env.local` in the repo root. `prisma.config.ts` also reads the root file. The web app and the `apps/web` scripts read `apps/web/.env.local`, so they probably won't see it there (unverified; check before running the dev server or scripts).
- 14-10-2026: For a read-only live-DB check, keep the script OUTSIDE the repo (session scratchpad), load `pg`/`dotenv` from the repo with `createRequire`, wrap it in `BEGIN TRANSACTION READ ONLY` … `ROLLBACK`, and print no connection details.
- 16-10-2026: Direct pushes to `ankit` main continued (14–15 Oct). Always `git fetch ankit` at the start of a session and read what landed: anything there is already live.
- 16-10-2026: Before trusting "fixed" or "tests passed" notes in a commit or doc, check that the code and the named test files actually exist. `docs/security/test-matrix.md` lists tests that aren't in the repo.
- 16-10-2026: After Rishabh's 14-10 commits, `npm install` adds one line to `package-lock.json` (`expo-file-system`, added to `apps/mobile/package.json` but missing from the lock). It's harmless; don't commit it as part of unrelated work. On the office PC it's kept in a git stash while switching branches.
- 16-10-2026: Cloudinary is a new data processor (employee photos, task proof, documents; probably stored outside India). The privacy notice and processor list may need updating. That's the owner's and the lawyer's call (rule 17).
- 26-10-2026: Cloudinary files are type `authenticated`. Only the server signs uploads (`/api/v1/cloudinary/sign`) and it chooses the folder: `flowhrms/<tenantId>/<folder>/<ownerId>/`. Older phone uploads under `flowhrms/<folder>/<ownerId>/` are still accepted. Delivery goes through `cloudinaryDeliveryUrl` (a short-lived `private_download_url`). `lib/cloudinary/ref.ts` is the client-safe part; never import `lib/cloudinary/server.ts` from anything a browser component imports, such as `lib/media/bucket.ts`.
- 26-10-2026: The rate limiter fails CLOSED. If `rate_limit_entries` is missing or broken, sign-in and sign-up are refused. The table now comes from a migration, not from the app at runtime.
- 26-10-2026: Phones running builds older than 26-10 sign Cloudinary uploads on the device with the old credential. They keep uploading until the secret is rotated, then stop. Rotate and ship the app update together.
- 26-10-2026: The Hostinger build does not run `prisma migrate`. A migration reaches the live DB only via `npm run db:migrate`.
- 26-10-2026: Office PC, PowerShell: `$env:DATABASE_URL=''` REMOVES the variable rather than setting it empty. Unit tests stay offline only because this PC has no `apps/web/.env.local`. Never run the integration project here without the owner's OK. Unit tests: `cd apps/web; npx vitest run --project unit`.
- 26-10-2026: PowerShell `Set-Content` garbles emoji in source files. Edit with the editor, or with a Node script.
- 26-10-2026: Lint the web app from `apps/web` (`npx eslint .`). From another folder ESLint can't find `eslint.config.mjs`.
- 26-10-2026: Rishabh's `9414fb0` was on `feature/Mobile_App` but NOT on main until the 26-10 merge. Check with `git log ankit/main..<branch>` before assuming a commit is live.
- 26-10-2026: Mobile identity comes ONLY from the Bearer token. Without one, `resolveApiAuth` falls back to the Supabase cookie, which the phone keeps from `/api/v1/auth/sign-in` and replays, i.e. "whoever signed in on this phone last". Builds older than `06e3962` work only through that cookie, which `proxy.ts` keeps fresh. So do NOT add `/api/v1` to `MARKETING_PATHS` (Antigravity suggested it on Rishabh's PC, 26-10) until those builds are retired, or their users are signed out after about an hour.
- 26-10-2026: In Expo Go development mode the app ignores `EXPO_PUBLIC_API_URL` and calls the computer running Expo on port 3000 (`apps/mobile/lib/api.ts`, `getApiBaseUrl`). A 404 from `/api/v1/...` there means that computer's dev server is stale or not FlowHRMS. Restart it after a pull or branch switch (delete `apps/web/.next/dev`).
- 26-10-2026: Remote names differ per machine. On Rishabh's PC `origin` = ankitkedia24/FLOWHRMS (public, live) and FLOWACORD1 isn't set up; on the office PC that repo is `ankit` and `origin` = FLOWACORD1. Name the repo, not the remote, in instructions.
- 26-10-2026: Current Expo Go only opens SDK 58 projects; the app is on SDK 57 ("Project is incompatible with this version of Expo Go"). Use an older Expo Go (Android), a development build, or upgrade the project.
- 17-11-2026: On the office PC only `C:\dev\FlowHRMS\.env.local` exists, and it points at the LIVE database. Worktrees (`C:\dev\FlowHRMS-pages`, `-play`) have none, so tests there run offline. Live commands (migrate status/deploy, read-only checks) load that file through a small wrapper kept in the session scratchpad, which never prints values.
- 17-11-2026: Apply a migration to live BEFORE pushing main, because a push to `ankit` main deploys. Additive migrations (a new enum value) are harmless to the running build.
- 17-11-2026: Deleting a company: use the platform's bin icon (`lib/platform/delete-company.ts`), not the script, which still deletes rows only. It removes rows (one transaction), then sign-ins of people in no other company, then files. `purgeTenant` never deletes a platform admin's or Flowacord support's login. The delete is recorded as platform audit event `tenant.deleted` (`metadata.closedCompany`, removed with the security log after a year). Flowacord's own workspace (plan INTERNAL) can't be deleted.
- 17-11-2026: `getDb()` hides SUPPORT memberships from findMany/count unless the filter names "SUPPORT" (`lib/db.ts`). Anything that must see every membership (file lists, deletes) names it: `OR: [{ status: "SUPPORT" }, { status: { not: "SUPPORT" } }]`.
- 17-11-2026: Staging is a separate Supabase project, Cloudinary environment and Hostinger app (`docs/md/ENVIRONMENTS.md`). `APP_ENV` (production | staging | development) is read at BUILD time. Orphan-file deletion needs `APP_ENV=production` as well as `ORPHAN_CLEANUP_DELETE=on`, and production's Supabase project behind both the database and the sign-ins. Add `APP_ENV=production` to production before switching deletion on.
- 17-11-2026: `npm run env:bootstrap -- --settings <file>` checks only; add `--apply` to run. Not `--env-file`: Node itself takes that flag. Test-login passwords go to `staging-logins.local.txt` next to the settings file (git-ignored).
- 17-11-2026: `next.config.ts` must not import local TypeScript files: `next build` copes, `next dev` fails with "Cannot find module".
- 17-11-2026: There is no account linking by email at sign-in (SETUP.md is out of date). A login works only once `users.authUserId` is set: invites, sign-up and env:bootstrap set it.
- 17-11-2026: A local `next build` run by Claude ended with a Next.js "SecurityFatalError" urging `next upgrade --agent=security`, after compiling every page. Not acted on; checking whether Next 16.4.3 is really affected is a separate task.
- 30-11-2026: **Coupons: never roll the website back to a build older than `f0b04a8` once a coupon payment exists.** The old code would issue a discounted invoice without the discount line (a wrong GST invoice). Fix forward instead. The coupon migration `20261130120000_coupons` is additive, so the old build runs fine against the new schema; the danger is only the invoices it would write.
- 30-11-2026: A payment stores its coupon as it was at checkout (`couponId`, `couponCode`, `discountPaise`, `grossPaise` on `billing_payments`). Editing or switching off a coupon never changes a payment or an invoice already made. Coupons can't be deleted (they are evidence for invoices); switch them off. A code counts as used when the payment is PAID; at checkout the company's open orders from the last 30 minutes (`ORDER_REUSE_MINUTES`) also count, because unpaid orders never expire.
- 30-11-2026: Coupon arithmetic is whole rupees: discount = floor(gross × % / 100), then the cap, then at most gross − 1 (Razorpay needs a positive amount, so "100% off" charges ₹1). GST is on the amount after the discount. `quote()`'s `subtotalPaise` is now the TAXABLE amount; `grossPaise` is the price before the discount.
- 30-11-2026: Wrong coupon codes are limited to 10 per company per 10 minutes (`lib/billing/coupon-tries.ts`). Every refused code counts, including expired or already-used ones.
- 29-11-2026: Consent records can store `purposes` as a list or as `{required, optional}`. Read them only through `purposeChoices()` (`lib/consent/chain.ts`). Two developer curl test records in the live chain have the non-list shape, so the consents page honestly reports the chain as broken at that point; that is expected, not a new fault.
- 29-11-2026: A client component that the server re-renders after its own action (revalidatePath) unmounts if the page stops rendering it. The fresh-invitations list closed itself this way. Keep such components always rendered, let them hide themselves, and refresh only when the person closes them.
- 29-11-2026: Saving a plan now refuses prices that make no sense (`lib/billing/plan-checks.ts`): yearly dearer than 12 × monthly, a plan dearer than another at every company size without an extra module, and two plans on sale with the same order number.
- 03-12-2026: Raw SQL through the node `pg` driver shows Prisma's `timestamp without time zone` columns as the COMPUTER's local time, so on an India PC every time looks 5½ hours early (a 12:31 PM punch printed as 7:01). The database holds UTC and the app shows it correctly. In read-only scripts cast to text, or use `to_char(col + interval '5 hours 30 minutes', ...)`.
- 03-12-2026: The phone (`/api/v1/attendance/punch`) judges a check-in's location with `judgeCheckInLocation`, built from the web's own pieces (`candidateBranches`, `effectiveRadiusM`, `assessArea` in `lib/attendance/policy.ts`), since f3ff14a. Change the rule there and both follow. Inside/outside is by distance only; GPS worse than 200 m is UNCONFIRMED (approval); roaming staff match a location whose radius contains them before a nearer one. Since a94b897 there is no phone-only rule left: `judgeCheckInLocation` takes `locationRequired` (the company's `geofence` feature, resolved as the web does), and with it off, or no location to judge against, the outcome is NOT_REQUIRED and nothing goes for approval. Approval on the phone is decided from the outcome (OUTSIDE or UNCONFIRMED), never from the old `classification` field, which stays in the reply only for older app builds. With the switch off the phone also skips its own GPS accuracy (>100 m) and 30-second age refusals.
- 03-12-2026: The Play Store builds up to versionCode 4 (19-11-2026, commit 2d9aee6) have NO over-the-air support: `expo-updates` arrived on 28-11 (9671908). Nothing published with `npm run update:*` reaches them; only a new store build does. Every build says "Version 1.0.0", so the phone's version number doesn't tell you this: check `eas build:list` (commit per build). The first build with OTA is versionCode 5 (03-12-2026, commit 18ffa33).
- 03-12-2026: The Expo project (`683a74bd…`, slug `flowacord`) belongs to the team **flowacord1s-team**; the Expo account that can reach it is `flowacord1` (also Admin in `flowacordteam`). `info@flowacord.com` (account `flowacord`) can NOT see it. `eas login` in a non-interactive shell: `eas login --device --non-interactive`, the owner approves in the browser and reads out a number, then `--resume <id> --match <number>`.
- 03-12-2026: `eas build` uploads the working folder including UNTRACKED files that aren't git-ignored (the main folder holds a company dry-run file and a security .docx). Start store builds from a clean temporary worktree of `main` with `node_modules` junctioned in; remove the junctions with `rmdir` BEFORE `git worktree remove`, so the real `node_modules` is never followed.
- 03-12-2026: In the app, Owners and Admins (`isAdmin`: role Owner or Admin) get the admin dashboard, not the employee home. Anything personal (field visits, own check-in) must be on both, or admins lose it. Field visits now use `FieldVisitsHomeCard` on both, shown only when `GET /api/v1/field-visits` returns `home` (never owners; the company's recorder rule).
- 03-12-2026: Run `npx prisma generate` from the repo ROOT (`prisma.config.ts` → `prisma/schema.prisma`). From `apps/web` it can't find the schema, and a stale client shows dozens of false tsc errors in `lib/route/service.ts`.
- 03-12-2026: The Field visits → Routes team list shows each day's STORED summary (`route_days`: distance, flags, summary), recomputed only when that phone uploads points. The day page re-analyses live. After a change to `lib/route/analyse.ts`, days already stored keep their old numbers and wording until the phone sends again, so the list and the day page can disagree. Re-summarising stored days is a live write (owner's OK).
- 03-12-2026: Route signal STOPPED with detail `no_consent` means the phone was recording and stopped because route sharing ended: the person's own "Stop sharing my route" or the consent being withdrawn. CONSENT_MISSING alone means it was never on. Read the detail (`RouteSignalIn.detail`) before choosing the wording.
- 05-12-2026: Overtime's cut-off for a visit is the first occurrence of the company's last check-out time AFTER THE DAY'S FIRST CHECK-IN (`cutoffAfter`), used everywhere: the auto check-out cap, the overtime window, closing overtime, the watch. More than MAX_OPEN_VISIT_HOURS after check-in means no cut-off (no watch, no overtime that day).
- 05-12-2026: Overtime started after midnight belongs to the PREVIOUS day's record. `overtimeAtCheckIn` (`lib/overtime/punch.ts`, shared by web and phone) looks at the latest earlier record whose overtime window contains now. Check-out finds the open overtime punch there.
- 05-12-2026: Overtime is effectively OFF while Attendance → Permitted-area check (`geofence`) is off, whatever the stored switch says (`overtimeIsOn`). Check-in then behaves as before the feature. Turning overtime ON needs the check; unrelated saves don't.
- 05-12-2026: Settings refuse a last check-out time strictly inside any shift (overnight-aware, e.g. 23:00 inside 22:00–06:00). They also refuse turning overtime off, clearing the time, or turning auto check-out off while anyone has an overtime visit open. The shift editor is NOT checked against the stored time.
- 05-12-2026: Settle is lazy (no scheduler). It now also runs company-wide on the Overtime page, `GET /api/v1/overtime`, and payroll calculate/approve. It closes open overtime visits even with auto check-out off (cut-off, else check-in + 18 h), and finishes any request whose punch is closed but `toAt` is null.
- 05-12-2026: During the after-hours watch, `GET /api/v1/route/status` says `record: false` plus `watch: {until}`. Old phone builds therefore stop, and new builds keep an already-running recording (never start one) with no pill. After-hours points are kept only up to the first two consecutive outside points. Points before an overtime start are not cut yet (open item, §5).
- 05-12-2026: Payroll's overtime earning key is `approved_overtime`. Company pay items can't use it (`componentSchema`). A run calculated before an overtime change shows as changed and must be recalculated before Approve.
- 05-12-2026: To run Prisma or scripts from a worktree against live without creating a `.env`, load the main folder's env inside node and filter URLs out of the output: `node -e "require('dotenv').config({path:'C:/dev/FlowHRMS/.env.local',quiet:true}); require('child_process').execSync('npx prisma migrate status',{stdio:'inherit',env:process.env})"`. Run `migrate status` first, so only the intended migration is pending.
- 05-12-2026 (resolved by the `dfc29a0` merge, main now has the folder): Live now has migration `20261205120000_overtime`, but main's folder didn't have it until `attendance/overtime` was merged. `prisma migrate status` from main will list it as applied but missing locally. That's expected; don't "fix" it.
- 05-12-2026: Pushing to flowacord `main` now DEPLOYS automatically (`deploy-production.yml` gained `on: push: main`, Rishabh's PR #8/#9). `main` has a ruleset (FLOWHRMS-MAIN-PROTECTION): PRs only, 1 approval from someone other than the last pusher, threads resolved, no force-push. FLOWACORD1 can't approve its own push; the owner approves as `flowacord`, then FLOWACORD1 can merge (`gh pr merge N --merge --match-head-commit <full sha>`). Never bypass the ruleset.
- 05-12-2026: `npm run update:production` is broken with today's eas-cli: `eas update --non-interactive` demands `--environment`, and the script passes none. Do NOT pass `--environment production`: the EAS production environment holds `GOOGLE_MAPS_IOS_API_KEY` (and `GOOGLE_SERVICES_JSON`), and `app.config.ts` copies a present Maps key into plugin props, i.e. into the public update manifest. The EAS `development` environment is empty, so the 05-12 OTA ran `eas update --channel production --environment development --platform all --non-interactive` with the script's env (eas.json production `EXPO_PUBLIC_*`, `EXPO_NO_DOTENV=1`, `FLOWHRMS_PUBLISHING_UPDATE=1`, Maps vars removed), from a clean worktree detached at the merged main commit (the main folder is never clean: untracked store assets). Also: with `shell: true` on Windows the `--message` must be wrapped in double quotes, and a `| tail` pipe hides eas-cli's exit code. Fixed 05-12-2026 (PR #12, `908fe68`): the script now passes `--environment development` and `--non-interactive`, quotes the message on Windows, drops any GOOGLE_MAPS/GOOGLE_SERVICES variable, and allows a detached checkout of a commit that is on a remote main. Publish with `npm run update:production -- "message"` from a clean worktree detached at the merged main commit.
- 05-12-2026: The platform Delete button AND the server (`lockoutPrecondition` DELETE) refuse any company on plan INTERNAL, so internal test companies are deleted with `scripts/delete-tenant.ts`. `npm run delete-tenant` from `apps/web` fails ("client password must be a string") because `.env.local` lives in the repo root; run it from the root instead: `node_modules/.bin/tsx --tsconfig apps/web/scripts/tsconfig.json apps/web/scripts/delete-tenant.ts --slug <slug>` (dry run), then add `--confirm <slug>` (slugs can contain spaces: quote them). It deletes rows only. Then remove the listed sign-ins (`companyDeleteDeps().deleteSignIn`) and Storage files (`listStorageFiles` + `deleteOrphanFile` from `lib/storage/orphan-sweep.ts`, prefix = company id). The Office PC has no Cloudinary keys, so Cloudinary leftovers can't be listed or removed from it.
- 05-12-2026: Closing an account (`closeAccount`) keeps its phone and email until the purge (90 days later, `ACCOUNT_RETENTION_DAYS`). To give the number to someone else sooner, clear it on the closed account explicitly (with an audit event). Closing a platform admin is refused (a STOP in `deletion-plan.ts`): remove `isPlatformAdmin` first (audit `platform_admin.revoked`). A company's only owner is also a STOP, so delete or hand over the company first.
- 05-12-2026: There is no screen that adds an EXISTING user to another company: the invite flow refuses an email or mobile already used anywhere. Moving someone was a direct `tenant_memberships` insert copying the invite flow's fields (role, designation + designationId, branch, employment type), plus audit `employee.added`.
- 05-12-2026: To call the app's own server code from a one-off script outside the repo: run `node_modules/.bin/tsx --tsconfig apps/web/scripts/tsconfig.json <script>` from the repo root (maps `@/` and `server-only`), load dotenv by absolute path before anything else, set `DATABASE_URL` from `DIRECT_URL`, and import app modules dynamically with `file:///C:/dev/FlowHRMS/apps/web/src/...ts` URLs (plain Windows paths fail in the ESM loader).
- 05-12-2026: **The AWS deploy never touches the database.** The server runs `npm ci` (only `prisma generate`), `scripts/build-production.cjs`, then switches the release; nobody runs `prisma migrate deploy`. PR #11 went live before its migration and six screens failed for ~25 minutes. Release order for any change with a migration: run the read-only precheck, apply the migration to live (owner's OK), THEN merge. Since PR #12 (`908fe68`, its first run on 05-12-2026 passed), `build-production.cjs` runs `prisma migrate status` first (`scripts/check-migrations.cjs`) and fails the build when a migration is not yet applied, so the running release stays; then apply it and re-run the deploy workflow (Run workflow → confirm). A database AHEAD of the commit (rollback) and a check that can't run don't block.
- 05-12-2026: Since PR #11 every sign-in reaches Supabase Auth from the AWS server, i.e. ONE IP for all users. Supabase limits sign-ins and token refreshes per IP, so the owner raised them (Authentication → Rate Limits: sign-ins 300, token refreshes 600 per 5 minutes). Never switch on CAPTCHA / bot protection: the server can't solve it, and nobody could sign in. Our own limiter (`rate_limit_entries`, per IP from X-Forwarded-For and per person) still stops password guessing.
- 05-12-2026: Supabase's admin API has no "sign out user X": `admin.signOut()` takes the user's own JWT. `endSessions` (`lib/employees/leaving.ts`) therefore deletes `auth.sessions` rows by `user_id` (refresh tokens cascade). Every request checks the token with `auth.getUser()`, which refuses a deleted session, so it takes effect on the next request. Before 05-12 it silently did nothing.
- 05-12-2026: Prisma `contains` escapes `_` and `%`, so the one-digit-off number search uses a raw `LIKE ANY(patterns)` query with bound parameters (`oneDigitOffUserIds`), scoped to the company and limited to 50 ids; a failure returns no extra ids, and the normal search still works.
- 05-12-2026: Password resets don't use Supabase's emails: `password_resets` holds our own hashed link tokens and SMS codes, and the new password is set with the admin API. Supabase's email rate limit doesn't apply to them.
- 06-12-2026: **Phone app: only the sign-in guard navigates on sign-out.** `AuthNavigationGate` in `app/_layout.tsx` sends anyone signed out to `/login`. A Sign out button that also called `router.replace('/login')` made two screen swaps at once, and Android was left on a blank white screen (PR #14). So after `signOut()` (or the session-expired handler), don't navigate; let the guard do it.
- 06-12-2026: **Store release path.** PR approval must come from `flowacord`; FLOWACORD1 (the PR author and last pusher) can't approve, and even `gh pr merge --admin` is refused by the ruleset ("approval from someone other than the last pusher"). There's no Play service account, so `eas submit` doesn't work: download the AAB, and the owner drags it into Play Console (Chrome's upload tool takes at most 10 MB; an AAB is ~80 MB). The owner's Chrome and the in-app browser are signed in to Play as the developer account (KEDIA TRADEK, app id 4976305835423376575). Managed publishing is off, so an approved release goes live by itself.
- 06-12-2026: An Android phone that shows "Work Email" on the sign-in screen is running a bundle from before 05-12-2026, i.e. it isn't getting OTAs (Android builds below versionCode 5 never do). Update the app from the Play Store first, then close and reopen it twice. Expo's error reports (EAS Observe) need a paid EAS plan, so there are no device crash logs to read.
- 06-11-2026: Hostinger's cron server runs in UTC. Jobs: push every minute; account purge `30 21 * * 0,3` (Mon/Thu 03:00 IST); orphaned-file sweep `30 22 * * 6` (Sun 04:00 IST), report-only until `ORPHAN_CLEANUP_DELETE=on`. They share `CRON_SECRET` (Bearer); logs in `$HOME/cron-*.log`.
- 14-10-2026: The exported chat history holds customer names and emails. Keep it outside the repo (`C:\dev\notes\` on the office PC). Write security details into this public handbook only in general terms.

## 8. Domain knowledge (read before redoing research)

| Topic | Where |
|---|---|
| Product principles, vision, modules, roles | `docs/md/PRODUCT-CONSTITUTION.md`, `PRODUCT-BIBLE.md`, `MODULES.md`, `USER-ROLES.md` (amendments 1–6) |
| Plan, phases, gap audit, pricing | `docs/md/IMPLEMENTATION_PHASES.md`, `MODULE_GAP_AUDIT.md`, `PLAN_ENTITLEMENT_MATRIX.md`, `PRICING_MIGRATION_PLAN.md`. The external pricing brief is not in the repo. |
| DPDP Act 2023 / Rules 2025 | `docs/md/DPDP-COMPLIANCE.md`, `LEGAL-REVIEW-SUPPORT-TERMS.md`, `SUPPORT-ACCESS.md` |
| Module specs | `docs/md/EXPENSES-MODULE.md`, `FIELD-VISITS-MODULE.md`, `PERFORMANCE-MODULE.md` |
| Payroll stance | D-P3-01..07 in `DECISIONS.md`, `README.md`, `PILOT.md` (no statutory research doc exists) |
| Mobile | `docs/MONOREPO-SPEC.md` (Expo, current); `docs/md/mobile/*` (Capacitor plans and 12 open decisions) |
| Brand | `docs/md/BRAND-GUIDELINES.md`; asset folder in §2 rule 13 |

## 9. How to work on this project (every session)

1. `cd C:\Users\ankit\OneDrive\Desktop\FlowHRMS` (office PC: `C:\dev\FlowHRMS`), then `git fetch flowacord`. If its main moved, merge it into local main first.
2. Read this file. Say which repo and branch you are working in.
3. New feature? Show the plan and wait for the owner's go-ahead (rule 4).
4. `git switch -c <area>/<name>` from the updated main.
5. Change the code. Typecheck, unit tests, the integration tests you touched, lint, and root `npm run build`.
6. Verify for real: the preview (only demo-co or the sample company) or the database read-only. Clean up any test rows.
7. Commit, with the handbook updated in the same commit (§10 line, plus §5/§7/§11 if they changed). There is no separate CHANGELOG file; §10 is it.
8. Fetch again, merge main into your branch, re-test, and push the branch to `flowacord`.
9. Merge to main **only with the owner's OK**, then push main to `flowacord`, run the deploy workflow with the owner's OK, and check the live site (§3).
10. Report to the owner: the local path, the branch, the commit id, GitHub links (flowacord/flowHRMS), what you tested, and what is pending.

## 10. Change log

Format: `DD-MM-YYYY · repo · commit · what & why (machine)`, newest first. A commit can't contain its own id, so write `(this)`. The next session replaces it with the real short id.

- 06-12-2026 · FlowHRMS · (this) · Handbook only: PR #14 merged, OTA 8bbe5871, versionCode 6 sent to Play review (§5, §7, §11) (Office PC)
- 06-12-2026 · FlowHRMS · (no commit, Expo + Play) · Owner's OK: OTA to `production` from `4d9802d` (update group `8bbe5871-fc1a-47dc-9ca2-9f51c75d44c4`), published from `C:\dev\FlowHRMS-overtime` detached at `4d9802d`; Android production build versionCode 6 (EAS `ea66a049…`) uploaded to Play Production (full rollout) and sent for review (Office PC)
- 06-12-2026 · FlowHRMS · 4d9802d · Merge PR #14 `fix/signout-white-screen` (approved by `flowacord`) (Office PC)
- 06-12-2026 · FlowHRMS · 7440c42 · Handbook only: PR #13 merged and live, the sign-out white screen and PR #14, the test phone without OTAs (§5, §7) (Office PC)
- 06-12-2026 · FlowHRMS · 4e74ad6 (branch `fix/signout-white-screen`, PR #14) · Phone app: stop the blank white screen after signing out; only the sign-in guard navigates (Office PC)
- 06-12-2026 · FlowHRMS · a83ad76 · Merge PR #13 `fix/open-items` (merged by the owner): custom role ranks, add-email by link, WhatsApp invite in the app, overtime follow-ups, invite-link security fix, staging logins file removed. Deploy run 47553373538. 2367 tests, tsc clean (Office PC)
- 05-12-2026 · FlowHRMS · 52da8d8 · Handbook only: PR #12 follow-ups merged and live (§5, §7) (Office PC)
- 05-12-2026 · FlowHRMS · 908fe68 · Merge PR #12 `chore/release-followups` (merged by the owner 16:53): sign-in wording, the deploy migration guard, the OTA script fix, sign out everywhere (`7111269`), fuzzy number search (`b2c2c64`). Deploy run 47544642787 passed the new guard. 2288 tests, tsc clean (Office PC)
- 05-12-2026 · FlowHRMS · 27a0c39 · Handbook only: mobile number as identity merged and live (§5), the release order and the deploy-never-migrates lesson, Supabase rate limits, test-account clean-up (§7) (Office PC)
- 05-12-2026 · FlowHRMS · 5797f96, b0609f6, f15537b (branch `chore/release-followups`, merged in PR #12) · Follow-ups: sign-in and support pages say "email or mobile number"; the production build refuses a commit whose migrations live lacks; the OTA script fixed (§7) (Office PC)
- 05-12-2026 · FlowHRMS · (no commit, Supabase) · Owner raised the Auth rate limits by hand: sign-ins 300, token refreshes 600 per 5 minutes per IP (Office PC)
- 05-12-2026 · FlowHRMS · (no commit, Expo) · Owner's OK: phone OTA to channel `production` from `896b164`, update group `c453817d-7a5f-46ee-beb1-4ecaf862f154` (runtime 1.0.0, Android versionCode 5+), published from `C:\dev\FlowHRMS-overtime` detached at `896b164` with `--environment development`; no Maps key in the bundle (Office PC)
- 05-12-2026 · FlowHRMS · (no commit, live DB) · Owner's OK: `prisma migrate deploy` applied `20261206120000_mobile_identity` to live ~15:05 after the precheck found 0 rows; verified tables, RLS, CHECKs and trigger (Office PC)
- 05-12-2026 · FlowHRMS · 896b164 · Merge PR #11 `users/mobile-number` into flowacord main (merged by the owner 14:38): mobile number as identity (§5). Auto-deployed by run 47531678336 BEFORE the migration (§7). 2257 tests, tsc clean (Office PC)
- 05-12-2026 · FlowHRMS · (no commit, live DB + Supabase Auth) · Owner's OK: 36 sample-company people given made-up mobiles; 223 test accounts deleted (with their 5 account-setup records and 16 sign-ins, 14 consent records kept); 64 unlinked test sign-ins deleted; one audit record per batch (Office PC)
- 05-12-2026 · FlowHRMS · 29339a2 · Handbook only: users and mobile numbers (§5), the live data changes below, gotchas on deleting INTERNAL companies, closing accounts and running app code from scripts (§7) (Office PC)
- 05-12-2026 · FlowHRMS · (no commit, live DB) · Owner's OK, each with an audit event: Rishabh's remaining login added to FLOWACORD (Employee); Demo Trading Co. (`demo-co`, INTERNAL test company) deleted by script; Rishabh's "CodeSchool Admin" login lost platform access and was closed; an empty INTERNAL company of the owner's and its only login deleted (sign-in removed too); mobiles added or moved so every real account has one. Read-only exports of all users went to the private notes folder, not the repo (Office PC)
- 05-12-2026 · FlowHRMS · 4f778d2 · Handbook only: overtime merged and live (PR #10, `dfc29a0`), phone OTA, auto-deploy on main, main ruleset, OTA script gotcha (Office PC)
- 05-12-2026 · FlowHRMS · (no commit, Expo) · Owner's OK: phone OTA to channel `production` from `dfc29a0`, update group `dfdd9328-0ffc-405f-83b8-d1718cdb2649` (runtime 1.0.0, Android versionCode 5+ get it; iOS not released yet). Includes every phone change on main since the last OTA (Office PC)
- 05-12-2026 · FlowHRMS · dfc29a0 · Merge PR #10 `attendance/overtime` into flowacord main (owner's OK, approved by `flowacord`): the overtime system (§5). Auto-deployed to AWS by run 47480761050 (health checks passed). 1772 web tests, web + mobile tsc clean before merging (Office PC)
- 05-12-2026 · FlowHRMS · 6c16165 · Add the users' PDF handbook `handbooks/FlowHRMS-Working-Hours-and-Overtime-Handbook.pdf` (working hours, check-in/out, overtime, overtime pay; 11 pages, made-up names) to this branch, at the owner's request (Office PC)
- 05-12-2026 · FlowHRMS · e1cb7da · Handbook only: record the overtime build (branch `attendance/overtime`, not merged), the live migration, the overtime gotchas, and the leaked staging-logins file (Office PC)
- 05-12-2026 · FlowHRMS · (no commit, live DB) · Owner's OK: migration `20261205120000_overtime` applied to live from the `attendance/overtime` worktree, and `setup-rls.ts` run (76 of 76 tables). Additive only, and not used by the live code yet (Office PC)
- 05-12-2026 · FlowHRMS · 8df47fe · Branch `attendance/overtime` (23 local commits from 5de238e, on flowacord/main f3c3d8c): the overtime system (§5). NOT merged, NOT pushed (Office PC)
- 04-12-2026 · FlowHRMS · 38dd1c9 · Handbook only: iOS release paused on Apple's account migration; Maps key, screenshots, `.easignore`, resume steps (Office PC)
- 04-12-2026 · FlowHRMS · 91753ac · App Help: the "How is my location used at check-in?" answer no longer has the background-location sentence ("…unless your company has switched route tracking on for you and you agreed…"), owner's instruction. LOCAL main, not pushed (Office PC)
- 04-12-2026 · FlowHRMS · 2a2c542 · App: iOS permission reasons cut to one short line each, owner's wording — location "FlowHRMS uses your location for attendance and field visits." / always "…during working hours for attendance and field visits." / motion "FlowHRMS uses motion during working hours for attendance and field visits." (were "If your company tracks your route and you agree…"). Native only, needs a store build. LOCAL main, not pushed. Also local, unpushed, from another session: bab8fce (version/build/commit at the bottom of the Menu), b42cd75 (no route-sharing screen at check-in). Mobile tsc clean (Office PC)
- 04-12-2026 · FlowHRMS · e521061 · Handbook only: the project moved to flowacord/flowHRMS and the live site to AWS; new deploy steps (Office PC)
- 04-12-2026 · FlowHRMS · 892aa77 · Merge flowacord/main (Rishabh's AWS deploy scripts + manual GitHub workflow) into main; pushed to github.com/flowacord/flowHRMS, now the only repo. Deployed by workflow run #5 (green, 5m 57s); live pages showed the route-tracking text change at 12:22 IST (Office PC)
- 04-12-2026 · FlowHRMS · a72b45f · Handbook only: record automatic route tracking (Office PC)
- 04-12-2026 · FlowHRMS · 466effc · Merge: route tracking is automatic (`route/automatic-tracking`, 9a77e7d), owner's decision 3–4 Dec 2026 (tracking during office hours only, consent already taken at sign-in, lawful in India). (1) Tracking is on whenever the company has Field visits AND Attendance → Permitted-area check (`geofence`) on (`lib/route/switch.ts` `routeTrackingOn`); everyone except OWNER is tracked (`trackedRole`). The rules' route switch, the "Who's tracked" list (`TrackedPeople.tsx`, `lib/route/actions.ts`) and the app's Who's tracked sheet are gone; PATCH `/api/v1/route/tracked` always 409; `canChooseTracked: false`. (2) Field visits work with no Publish step: `loadFieldVisitsPolicy` returns the default rules as version 0 until the company publishes. (3) The employee notice's `work_route` box is asked as REQUIRED (`lib/consent/asked.ts` `ALWAYS_REQUIRED` / `askedPurposes`) without changing the published notice (its sha256 covers each box's required flag, so a text change would need a new published version). `consentStatus(…, mustHave)` makes someone on the current version without the box `outdated`, so they get the consent screen at the next page load / app open. EMPLOYEE_V5 is built from V4 and keeps `work_route` — if a future version drops that box, `ALWAYS_REQUIRED` would lock every employee out. (4) Route sharing can't be withdrawn on its own (web, app Stop sharing removed; old builds refused). (5) Privacy policy / data-safety page: "optional" and "stop at any time" removed. Read-only impact: 71 staff in 5 companies with tracking on; only 4 people (one company) newly asked to tick the box. 1468 tests pass, web + mobile tsc clean. Pending: OTA publish of the mobile changes (owner's OK; only versionCode 5+ get OTA); Play data safety / background location and App Store privacy answers + reviewer notes still say opt-in (owner updates); docs ROUTE-TRACKING.md, PLAY-DATA-SAFETY.md, IOS-APP-STORE.md still describe opt-in (Office PC)
- 03-12-2026 · FlowHRMS · f533a75 · Handbook only: record the route-day fixes (Office PC)
- 03-12-2026 · FlowHRMS · 0bd7844 · Merge: route day reads still desks, step walks and switched-off sharing correctly (`route/still-gaps-and-step-walks`, d9df02e). (1) Up to 30 quiet minutes with the phone saying "still" at the same spot on both sides and no reason given now continue the stop instead of flagging "No route for 12 min — nothing received". (2) Dead reckoning ignores steps far more than the distance between two fixes needs (walking about inside one place) and must end near the second fix by itself; it had drawn "Walked 1.3 km · 3 min" from a morning at a desk. (3) The smoother's backward gain was transposed (F·P for P·F'): harmless for fixes seconds apart, it threw points hundreds of km off across long quiet stretches, which the first fix exposed; fixed, and a smoothed point never moves further than its own error. (4) A gap after the phone stopped because route sharing was switched off (STOPPED `no_consent`) now says "switched off route sharing on their phone", not "hasn't agreed"; signal `detail` is now loaded. Read-only check over every tracked day (3): the reported day went from 1.33 km / 7 flags to 0 m / 1 flag; another day now shows a real 61 m vehicle arrival the old smoother flattened. 1451 tests pass, tsc and lint clean (Office PC)
- 03-12-2026 · FlowHRMS · 9dc2e3a · Handbook only: record the app's field-visits card, the OTA gap in Play builds ≤ 4, the Expo account, and build hygiene (Office PC)
- 03-12-2026 · FlowHRMS · 18ffa33 · Merge: Field visits card on the app's home screen for admins too (`mobile/field-visits-home-card`, dffc477). Field visits were reachable only from "Log Field Visit" on the employee home, so Admins (admin dashboard) could never start a trip from the phone. New `FieldVisitsHomeCard` on both dashboards (Going out / Back at office tapped there; Reached opens My field day with the place sheet; End visit opens My field day), "Field visits" in the menu, old button removed. Mobile tsc clean, Android bundle builds. Not OTA-able to current Play builds (see §7): Android production build versionCode 5 started on EAS from this commit with the owner's OK; Play upload is the owner's call (Office PC)
- 03-12-2026 · FlowHRMS · 869488e · Handbook only: record the phone's location-switch fix (Office PC)
- 03-12-2026 · FlowHRMS · a94b897 · Merge: phone check-ins follow the company's location switch (`attendance/phone-location-switch`, 981cb1f). With the `geofence` feature off the phone now records NOT_REQUIRED and sends nothing for approval (it judged location regardless), and in a company with no locations it records NOT_REQUIRED (it said INSIDE, or with location off sent the check-in for approval). `/attendance/today` reports `locationRequired`; `branchMissing` only when location is judged; the punch reply adds `outcome`. Read-only check: no live company has the switch off or lacks a located branch, so no past check-in would have changed. 12 tests in phone-check-in-location; 1442 unit tests pass, tsc and lint clean (Office PC)
- 03-12-2026 · FlowHRMS · 5e2739e · Handbook only: record that phone and web now share one location check (Office PC)
- 03-12-2026 · FlowHRMS · f3ff14a · Merge: phone check-ins judged by the web's own location rules (`attendance/phone-web-same-check`, 3d45d4b). Removed the phone's own "boundary uncertainty" band (distance ± accuracy sent borderline check-ins for approval) and its nearest-by-distance match for roaming staff; both are now `judgeCheckInLocation` (see §7). Effect: a phone check-in within the radius with usable GPS is INSIDE (in the 30 days before, 1 of 98 live check-ins had gone for approval only because of the band). 9 new tests; 1439 unit tests pass, tsc and lint clean (Office PC)
- 03-12-2026 · FlowHRMS · a660b8f · Handbook only: record the phone radius fix (Office PC)
- 03-12-2026 · FlowHRMS · 4ae5097 · Merge: phone check-ins use the company's default radius (`attendance/phone-default-radius`, eae47c9). A location without its own radius was judged on the phone with a fixed 300 m; now `effectiveRadiusM` (own radius, else Attendance & pay rules default) in the check, its messages and the radius `/api/v1/attendance/today` reports. No live location lacked its own radius at the time, so nothing changed for existing customers. 1430 unit tests pass, tsc clean (Office PC)
- 03-12-2026 · FlowHRMS · fdb40d5 · Handbook only: record the no-home-location fix, the live email correction, the unfinished Change email button and three new gotchas (Office PC)
- 03-12-2026 · FlowHRMS · c0835f8 · Merge: never judge a check-in against someone else's work location (`attendance/no-home-location`, 003d4de). A person with no home location, in a company with locations, was judged on the phone against whichever location the database returned first, and the app named it as theirs; on the web the check-in passed without review although the screen said it would go for approval. Both now record it as UNCONFIRMED, sent for approval with the reason "Your work location isn't set" (`NO_WORK_LOCATION`, `assessArea({ areaMissing })` in `lib/attendance/policy.ts`). The phone names only their own location (`workLocationLabel`: own name, "Work location not set", or "Any of your locations" for roaming staff); the team list shows "Not set" / "Any location" instead of the viewer's location. Companies with no locations unchanged. No DB change, no app update. 1430 unit tests pass, tsc clean (Office PC)
- 30-11-2026 · FlowHRMS · 33e0fb4 · Handbook only: record the 19-11 → 30-11 merges, the coupon release and its "don't roll back" rule, and today's live data clean-up (Office PC)
- 30-11-2026 · FlowHRMS · f0b04a8 · Merge: coupon codes for subscription payments (`billing/coupons`, c41f4f1). Platform → Coupons (percent with optional cap, or fixed ₹; valid from/until; optional total uses; once per company; switch off any time), coupon box on the Subscription page, server re-check at Pay under the per-company lock, discount line before GST on both invoice renderers, coupon shown on the company page's payments. Spec `docs/superpowers/specs/2026-11-29-coupons-design.md`, plan `docs/superpowers/plans/2026-11-30-coupons.md`. Migration `20261130120000_coupons` applied to live and `setup-rls.ts` run (75 of 75 tables) BEFORE the push, with the owner's OK. 1419 unit tests pass, tsc clean (Office PC)
- 29-11-2026 · FlowHRMS · f4b11cc · Merge: plans page catches price mistakes (`plan-checks.ts`), splits plans on sale from hidden ones, and compares prices at 10/25/50/100/200 employees (Office PC)
- 29-11-2026 · FlowHRMS · 6175742 · Merge: consent records page reads both stored shapes of a record's choices (`purposeChoices`); the page had crashed (Office PC)
- 29-11-2026 · FlowHRMS · f6edbea · Merge: the fresh-invitations list stays open until Done (Office PC)
- 29-11-2026 · FlowHRMS · 3a45230 · Merge: "Send them all again" for expired invitations (up to 50 at a time) and "Send on WhatsApp" links (wa.me, nothing sent automatically) (Office PC)
- 29-11-2026 · FlowHRMS · 02a75f3 · Merge: platform companies list full width, one line per company (expiry, owner email and mobile), and search by company, GSTIN, city, or a member's name, email or phone (`?q=`, "/" to focus) (Office PC)
- 29-11-2026 · FlowHRMS · 84e76fc · Merge: one free trial per person, and the iPhone guide's privacy answers (Office PC)
- 28-11-2026 · FlowHRMS · 0cfde2a · Merge: iPhone app for the App Store, and over-the-air updates for both phones (Office PC)
- 24-11-2026 · FlowHRMS · 2401eb1 · Merge: new free trials run 7 days, on the website and in the app (Office PC)
- 19-11-2026 · FlowHRMS · 2d9aee6 · Android: declare portrait screen and wifi optional, so Google Play stops hiding the app (Office PC)
- 17-11-2026 · FlowHRMS · 2d51d9b · Handbook only: record the staging environment work and its gotchas (Office PC)
- 17-11-2026 · FlowHRMS · 2351816 · Staging environment (branch `env/staging`, not merged to main): `npm run env:bootstrap` (refuses production), APP_ENV banner + noindex, orphan cleanup deletes only in production, "FlowHRMS Staging" app on the `preview` profile, CI workflow, `docs/md/ENVIRONMENTS.md`; `prisma/seed.ts` imports fixed (Office PC)
- 17-11-2026 · FlowHRMS · 0df01fa · Handbook only: catch the change log up from 28-10 to 17-11 and record the company-delete gotchas (Office PC)
- 17-11-2026 · FlowHRMS · 38a43ba · Merge: delete a company from the platform (bin icon next to Suspend; reason + slug + code emailed to info@; rows, sign-ins and files) and filter companies by status (Active by default). Migration `20261117120000_platform_delete_code` applied to live before the push (Office PC)
- 17-11-2026 · FlowHRMS · 732e459 · Platform: delete a company from everywhere, and filter companies by status (Office PC)
- 06-11-2026 · FlowHRMS · 39a23b9 · Merge: Data Safety matches an Android app without maps (Office PC)
- 06-11-2026 · FlowHRMS · db6343c · Merge: route tracking stops when it should, and people can stop it (Office PC)
- 06-11-2026 · FlowHRMS · 9d704ad · Merge: Data Safety answers, monitoring-tool flag, fewer Android permissions (Office PC)
- 06-11-2026 · FlowHRMS · 0bd82e5 · Merge: accounts close at once and are erased within 90 days (twice-weekly purge cron); closed companies' audit events removed after a year; orphaned-file sweep (Office PC)
- 06-11-2026 · FlowHRMS · 4ff7815 · Merge: consent records the exact notice shown; Privacy Policy v6 (Office PC)
- 05-11-2026 · FlowHRMS · 9a60296 · Merge: the app's consent screen shows the notice being agreed to, and accepts it
- 05-11-2026 · FlowHRMS · 72fb04f · Merge: RLS on every table, no API-role access, Privacy Policy links in the app
- 04-11-2026 · FlowHRMS · b25ffe4 · Merge: sign-up checks every notice first, and a failed sign-up can be tried again
- 03-11-2026 · FlowHRMS · b082e98 · Merge: route every 2 s, activity recognition, dead reckoning through short GPS gaps
- 03-11-2026 · FlowHRMS · 9eda2c5 · Merge: route draws where people really went
- 03-11-2026 · FlowHRMS · b527598 · Merge: push notifications reach the person's phone
- 03-11-2026 · FlowHRMS · e619e11 · Merge: app builds pick up Firebase's push config from EAS
- 03-11-2026 · FlowHRMS · c40cfaf · Merge: field visit taps and manager updates in the app
- 02-11-2026 · FlowHRMS · 82f4baf · Merge: every time in IST, on the app as on the website
- 02-11-2026 · FlowHRMS · 56bbd7d · Merge: route tracking for field staff, with their agreement
- 31-10-2026 · FlowHRMS · 219725e · Merge: shared validation, calmer app messages, task cards and upload logs
- 29-10-2026 · FlowHRMS · b576ff8 · Merge: dependency advisories fixed
- 29-10-2026 · FlowHRMS · 70f9bb4 · Merge: Next.js 16.4.3 security upgrade
- 29-10-2026 · FlowHRMS · 270febd · Merge: plans bought on the website, honest app screens, photo leak fix, app icon
- 29-10-2026 · FlowHRMS · 5f49864 · Merge: automatic check-out at the end of a shift
- 29-10-2026 · FlowHRMS · ce68837 · Merge: mobile in-app account deletion, password reset and wording fixes
- 28-10-2026 · FlowHRMS · 56c6fd9 · Merge: homepage redesign with the owner's dashboard artwork
- 28-10-2026 · FlowHRMS · 3dbac5c · Merge: public Privacy Policy, Account Deletion and Data Safety pages
- 26-10-2026 · FlowHRMS · b0e989b · Handbook only: record the mobile session fix, the remote names on Rishabh's PC, the Expo dev URL and SDK gotchas, and the mobile fixes still to do (Office PC)
- 26-10-2026 · FlowHRMS · 8bc3e1b · Merge: mobile app uses its own session, never a leftover cookie (Office PC)
- 26-10-2026 · FlowHRMS · 06e3962 · Stop the mobile app acting as whoever signed in on the phone last (Office PC)
- 26-10-2026 · FlowHRMS · 84da1b4 · Handbook only: record the 26-10 security fix and merge, the owner's to-do list (rotate the Cloudinary secret, migration + RLS, mobile update), what is still open, and new gotchas (Office PC)
- 26-10-2026 · FlowHRMS · 1a402f3 · Merge: security/mobile-hardening into main, live on push; brings Rishabh's 9414fb0 too (Office PC)
- 26-10-2026 · FlowHRMS · 319781b · Make the mobile API follow the web's access rules, keep Cloudinary files private, record consent on every company creation, fix invites, harden the rate limiter, delete risky scripts, repair the live-DB tests (Office PC)
- 16-10-2026 · FlowHRMS · 038ea05 · Handbook only: record Rishabh's 14–15 Oct pushes (main `3c78282`), what they fixed in `/api/v1` and what is still open, the Cloudinary credential to rotate, and the correction that the remaining extra platform admin is Rishabh's and intended (Office PC)
- 14-10-2026 · FlowHRMS · daf2c0d · Handbook only: record the live `/api/v1` security issue (owner: no fix yet), the office PC, the "ask before any code change" rule, and the RLS correction (Office PC)
- 09-10-2026 · FlowHRMS · 61d9904 · Add PROJECT-HANDBOOK.md and CLAUDE/AGENTS pointers, so every session starts from the same facts (Ankit's PC)
- 01-10-2026 · FlowHRMS · c804bf8 · Publish lawyer-approved v3 Terms; support may open real companies once their owner accepts (Ankit's PC)
- 30-09-2026 · FlowHRMS · f96d7a0 · Flowacord support login, changes recorded as "Flowacord support" (Ankit's PC)
- 30-09-2026 · FlowHRMS · 4b289f1 · Crash emails, `/api/health`, encrypted backups + restore rehearsal, `/platform/system` (Ankit's PC)
- 30-09-2026 · FlowHRMS · 63c6224 · Unbuilt features never count as on; dead code; stale ops notes (Ankit's PC)
- 30-09-2026 · FlowHRMS · 02b7e19 · Suspend / end trial need a code emailed to info@ (Ankit's PC)
- 30-09-2026 · FlowHRMS · 26de26d · Scripts start again in the monorepo (`server-only` shim path) (Ankit's PC)
- 30-09-2026 · FlowHRMS · db53921 · Only the Owner decides their own expense claim (Ankit's PC)
- 30-09-2026 · FlowHRMS · 6d3f969 · Hardening batch 7: task proof, expense scope, honest notifications, storage upload rule (Ankit's PC)
- 30-09-2026 · FlowHRMS · f8385e0 · Hardening batches 2–6: approvals, files, payroll locks, dead ends, team scope (Ankit's PC)
- 29-09-2026 · FlowHRMS · 6782d66 · Publish the standalone server Hostinger runs (deploy fix after the monorepo) (Ankit's PC)
- 29-09-2026 · FlowHRMS · 72c155f · Take Rishabh's monorepo restructure (`5a5e9d9`: web → apps/web, Expo → apps/mobile) (Ankit's PC + Rishabh)
- 29-09-2026 · FlowHRMS · 0248acc · Hardening batch 1: nobody changes those above them, or themselves (Ankit's PC)
- 29-09-2026 · FlowHRMS · 57a81ea · Price as CORE / PRO / BUSINESS (Ankit's PC)
- 29-09-2026 · FlowHRMS · aa889c2 · Phase 0 audit of every module against the pricing brief (Ankit's PC)
- 29-09-2026 · FlowHRMS · 3fd3a6a · Send the invitations held until the owner confirmed their email (Ankit's PC)
- 29-09-2026 · FlowHRMS · 8bdbd58 · Build for production with webpack, not Turbopack (Ankit's PC)
- 29-09-2026 · FlowHRMS · 4e0ab76…63abf0f · Field visits P1–P5, module switched off (Ankit's PC)
- 28-09-2026 · FlowHRMS · 9f7c137 · Designations, inline adds, map, photo, logo, ID cards (Ankit's PC)
- 27-09-2026 · FlowHRMS · b236ea9 · Plans and payment in the app (Razorpay, GST invoice) (Ankit's PC)
- 27-09-2026 · FlowHRMS · bdd04c1 · Self-serve free trial with DPDP consent recorded as proof (Ankit's PC)
- 14-09-2026 · FlowHRMS · 42474c2 · Become FlowHRMS by Flowacord (rebrand from STF) (Ankit's PC)
- 07-08-2026 → 08-09-2026 · STF / FlowHRMS · 785e982…5eb82c1 · Phase 1 foundation through V1: attendance, leave, tasks, payroll inputs, offline queue, onboarding and action queue, performance, expenses E1–E2. 162 commits on main in total (Ankit's PC)

## 11. Memories from each computer / person

### Ankit's Windows 11 PC (Claude Code; 07-08-2026 → 09-10-2026)
- Claude Code here starts in `Desktop\SudarshanTaskForce` (the archive). Always `cd` to `Desktop\FlowHRMS`. Its memory notes live in `~/.claude/projects/C--Users-ankit-OneDrive-Desktop-SudarshanTaskForce/memory/`, with older ones under `...-FlowHRMS/memory/`.
- Owner preferences seen: short plain-language reports; links to everything; asks "done?" and expects verified results; approves plans via short answers; decides legal and pricing matters personally.
- The built-in browser pane is often signed in to hrms.flowacord.com as Flowacord Admin. hPanel sign-in does not persist there. Look, don't save, on real companies.
- Dev fixture: `FLOWHRMS_DEV_FAKE_SESSION=OWNER` in `apps/web/.env.local` (add one line, remove it after). It resolves to demo-co, but the fixture isn't a platform admin, so `/platform` pages can't be previewed with it.
- Results: 01-10-2026 — 1188 tests and the build pass. Support login tested end to end in the sample company (blood group A+ → O+ → back to A+).
- Incidents:
  - 29-09-2026: the monorepo deploy broke and sign-up was blocked by the notice bridge (both fixed).
  - 01-10-2026: the font build flake (fixed by Redeploy).
- Not done yet: no real backup exists (passphrase not set; Drive folder not created). No uptime monitor.

### Rishabh's computer
- (Rishabh adds his machine, OS, Node version and quirks here)
- 26-10-2026 (told by the owner): the repo lives in his OneDrive Documents folder. Its only remote is `origin` = https://github.com/ankitkedia24/FLOWHRMS, so `git push origin main` there is a live deploy. Expo runs there, so phones in Expo Go call its dev server on port 3000. Antigravity (an AI tool) also works on this machine.

### Office PC (Claude Code desktop; from 14-10-2026)
- Set up 14-10-2026: cloned `ankit` into `C:\dev\FlowHRMS`, renamed the remote to `ankit`, added `origin` = FLOWACORD1. Local `main` tracks `ankit/main`; the owner said leave it that way. `npm install` gave 1223 packages and 49 audit warnings. Owner: do NOT run `npm audit fix`.
- Claude's memory notes for this PC: `~/.claude/projects/C--dev-FlowHRMS/memory/`.
- Session 14-10-2026: read-only review of the web core and every `/api/v1` route. The web app's guards are sound: 39 of 43 server-action files guard, and the other 4 are the public sign-up and invite flows. The holes are in `/api/v1` (§5). Location exception found: the admin "use my location" button in `components/maps/LocationPicker.tsx` (setting office or place coordinates) reads the browser location outside check-in, check-out and field taps.
- One read-only live-DB query was run, with the owner's OK. No writes. No code changed.
- Session 16-10-2026: pulled `ankit` main to `3c78282` (fast-forward) and ran `npm install` (still 49 audit warnings). Then a read-only review of the 7 new commits; results in §5 and the private notes. No code changed and no DB access. FLOWACORD1 main is still held at `c804bf8` (owner's call).
- Session 26-10-2026: the owner asked for every open issue to be fixed. Work done on local branch `security/mobile-hardening` from `9414fb0`, with sub-agents for the route rewrites, the test repair and lint, plus an independent review whose findings were fixed. Two read-only live-DB checks with the owner's OK:
  - the rate-limit table exists and matches the migration;
  - Rishabh's `20261017*` migrations are applied;
  - RLS is off on two tables (§5).
- The owner chose to push the branch to `origin` first, then OK'd pushing it to `ankit` and merging. Main `1a402f3` was pushed to `ankit` (live deploy) AND to `origin`, which moved FLOWACORD1 main off its held `c804bf8`. That second push was not checked against the hold first; the owner was told. Private findings are updated in `C:\dev\notes\security-findings-2026-10-14.md`.
- The `package-lock.json` line from `npm install` is still in a git stash on main ("npm-install lockfile line (expo-file-system), office PC").
- Session 29/30-11-2026 (owner's OK for each live write; each recorded as a platform audit event):
  - Live data clean-up: 110 test companies deleted through the platform delete path (108 active plus 2 suspended), after a dry run the owner reviewed. Their sign-ins went with them where the person was in no other company; security-log entries were kept, detached. 7 real or sample companies remain. One admin phone was normalised to +91 format and one empty phone cleared.
  - A bulk invitation resend ran on the live site (14 emails) while testing the new button.
  - The coupon feature was built on `billing/coupons` with subagent-driven development (per-task reviews plus a final whole-branch review), merged locally, the migration applied to live, then pushed with the owner's OK.
  - `C:\dev\FlowHRMS-pages` is a worktree of `C:\dev\FlowHRMS` and normally has `main` checked out; its `.superpowers/` folder is git-ignored scratch (excluded via `.git/info/exclude`).
  - Still open (owner): what to do with the 2 developer test consent records; whether to send WhatsApp invites automatically through a provider; App Store items (review contact and demo login, screenshots, iOS Maps key, iOS build and submit).

- Session 02/03-12-2026:
  - Live data, owner's OK: one pending employee's mistyped invitation email was corrected on the live site (02-12-2026 17:02 IST) by a one-off script: sign-in account and user record changed together, the old pending invitation withdrawn, a new one sent, recorded as audit event `employee.email_corrected` ("Email corrected by Flowacord" in the activity log). Name and address are in the private notes only.
  - Built, NOT committed: a "Change email" / "Add email" button for people who haven't joined yet (`employees/change-invite-email` in `C:\dev\FlowHRMS-pages`, uncommitted). Rule `emailChangeRefusal` in `lib/invites/policy.ts` (never yourself, never someone with more access, only before they join or sign in); `changeInviteEmailAction` in `lib/invites/actions.ts` changes the sign-in account first and puts it back if the record can't be saved, withdraws the old link, sends a new invitation, audit `employee.email_changed`. 22 new tests. Waiting for the owner's on-screen check, then commit.
  - Merged and pushed with the owner's OK: the no-home-location fix (§10, c0835f8) the phone default-radius fix (§10, 4ae5097) the shared phone/web location check (§10, f3ff14a) and the phone following the company's location switch (§10, a94b897) and the app's Field visits card for admins (§10, 18ffa33).
  - Another session switched the main folder to `legal/kedia-tradek-brand` at 17:47 and committed 19119ce ("Legal pages name Flowacord as a brand of KEDIA TRADEK"). The owner asked for the main folder back on `main` and all work in it; that branch is kept, NOT merged or pushed by this session.
  - Expo: the CLI on this PC is now signed in as `flowacord1` (owner approved the device login). Android production build versionCode 5 (EAS build d0a8aabb…) started from 18ffa33; when it finishes, the owner uploads it to Play (or says which track to submit to). From that build on, app fixes can go over the air.
  - Design discussion, nothing built: a client wants a late check-in made up by staying late to count as a full day. Proposed per company: day by hours worked (full / half), automatic check-outs without proof marked "Not confirmed", then (phase 2, app update and store declarations) a location fence that keeps people checked in while inside and checks them out when they leave. Waiting for the owner's decisions. `attendance/auto-checkout` (530556c) is a local branch, not on main.
  - Route page fixes merged and pushed with the owner's OK (§10, 0bd7844): quiet desk stretches, impossible step walks, the smoother bug they exposed, and "switched off route sharing". The Routes team list still shows today's old stored summaries until each phone uploads again (§7); re-summarising them is offered, not done.
  - The phone in the sample company was signed in as Flowacord Admin (home Bhiwandi Warehouse), not the owner's own employee record, which is why its punch didn't show against that record.

- Session 04-12-2026 (iOS App Store release — PAUSED, resume when Apple clears the account):
  - Done: App Store Connect app 6840091857, version 1.0 — review notes saved (demo company "FLOWACORD", owner login flowacord1@gmail.com); 12 made-up screenshots in the Asset Library and attached (6.3" required slot from `app-store-assets/iphone-6.3in-1206x2622`, 6.9" slot from `iphone-6.9in-1290x2796`; both folders untracked, never commit). Maps key created and stored in EAS (§3).
  - Blocked: developer.apple.com/account shows the membership (team AL7B6JC74C, Individual) mid-migration to an organization with benefits disabled; the owner decides whether to finish it or ask Apple Support to withdraw it.
  - Resume: (1) owner runs `cd C:\dev\FlowHRMS\apps\mobile; npx eas-cli@latest build --platform ios --profile production --auto-submit`, Apple login Y (owner types password + 2FA), Y to certificate, profile, push key, ASC API key; (2) check the build is on the latest main commit; (3) attach the build to 1.0 and press Add for Review (owner approved) — stop before Submit to App Review; (4) owner records the demo video on a TestFlight internal build, attaches it under App Review Information, then submits when they say. EAS remote buildNumber is already 2 (attempts that stopped before upload still used numbers). OTA works in this build (expo-updates, channel production, runtimeVersion = app version).
  - Owner, 04-12-2026: route tracking is automatic and mandatory; show users no tracking wording beyond iOS's required one-line reasons; store listing unchanged. App Privacy answers stay accurate (location collected, linked, app functionality).

- Session 05-12-2026 (overtime system):
  - The owner approved the design ("build everything you have suggested… customised provision for overtime per hour rate", and "everything available on the web app should be on the phone app"). It was built with subagent-driven development in worktree `C:\dev\FlowHRMS-overtime` (branch `attendance/overtime`). Scratch files are in its git-ignored `.superpowers/sdd/2026-12-05-overtime/` (ledger with every ruling and deferred minor).
  - That worktree has no `.env` on purpose; tests run offline. The live migration was applied from it by loading the main folder's env inside node (§7).
  - Merged and live 05-12-2026 (PR #10 → `dfc29a0`, auto-deploy, phone OTA; §5, §10).
  - Still to do: the 2 follow-up fixes and the "late time made up" note (§5), fix `publish-update.mjs` (§7), a browser check on live by the owner, older Play builds (≤ versionCode 4) need a store update to see overtime, remove `staging-logins.local.txt` and rotate its passwords, and sharing the users' PDF handbook (in this branch at `handbooks/FlowHRMS-Working-Hours-and-Overtime-Handbook.pdf`; the repo is public, so the PDF is public too. Its chapter 11 owner box says the phone keeps checking after the automatic check-out until the person leaves; an employee copy without that box is offered, not made).

- Session 05-12-2026 (users and mobile numbers):
  - Read-only: list of users without a mobile, members of chosen companies, and a full export of all users and memberships (Excel, `C:\dev\notes\FlowHRMS-users-export-2026-12-05.xlsx`; holds personal data, never copy it into the repo). Passwords, salaries, files and location history were left out of the export.
  - Live writes with the owner's OK: see §5 and §10. The platform admin is now only info@flowacord.com.
  - Then, same day: the owner chose the design, the spec and plan were written and approved, and it was built with subagent-driven development in worktree `C:\dev\FlowHRMS-mobile` (git-ignored ledger `.superpowers/sdd/2026-12-05-mobile-number/progress.md`, every ruling and deferred minor). Pushed with the owner's OK, PR #11, merged by the owner, then migration, OTA and rate limits (§5, §10).
  - PR #12 (`chore/release-followups`) merged and live the same evening. Still to do: the open owner decisions in §5; a browser check of the signed-in screens on live by the owner; worktrees `C:\dev\FlowHRMS-mobile` and `C:\dev\FlowHRMS-handbook` can go once their branches are merged.

- Session 06-12-2026 (open items and sign-out):
  - PR #13 (`fix/open-items`) was merged by the owner and is live (§5). The owner changed the live platform admin's password, because the removed staging file held that email.
  - The owner reported a white screen after Sign out on Android. The fix is in PR #14 (§5, §7). With the owner's OK, one phone OTA carries PR #13's app screens and PR #14 once it's merged.
  - Then: PR #14 merged (`4d9802d`), the OTA published, and Android versionCode 6 uploaded to Play Production and sent for review (§5). Upload gotchas in §7.
  - Still to do: wait for Google's review of versionCode 6, then the owner updates the test phone from the Play Store and tests sign-out and the new flows; Rishabh changes the staging logins; iOS is paused (Apple migration); confirm the Cloudinary secret rotation; worktrees `C:\dev\FlowHRMS-mobile` and `C:\dev\FlowHRMS-handbook` can go once their branches are merged.

### (next computer — add a dated section here)
