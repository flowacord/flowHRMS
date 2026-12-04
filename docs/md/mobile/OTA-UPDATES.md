# Over-the-air (OTA) updates — FlowHRMS mobile app

FlowHRMS ships JavaScript changes to phones without a store release, using
EAS Update (`expo-updates`). One store build per app version; everything
after that goes over the air until something native changes.

## How it is set up

| Piece | Where | What |
|---|---|---|
| Update server | `apps/mobile/app.json` `expo.updates.url` | `https://u.expo.dev/<projectId>` |
| When phones look | `checkAutomatically: ON_LOAD`, `fallbackToCacheTimeout: 0` | Every app start, without making anyone wait; plus `lib/updates.ts` checks when the app comes back to the screen (at most every 30 min). A downloaded update is used from the **next** app start, never swapped in mid-task. |
| Which builds get an update | `runtimeVersion: { policy: "appVersion" }` | Every store build of the same `expo.version` (e.g. 1.0.0) on both Android and iPhone. |
| Channels | `apps/mobile/eas.json` `build.*.channel` | `production` (store builds), `preview` (internal APKs), `development`. |
| Flags an update carries | `apps/mobile/ota-flags.json`, read by `app.config.ts` | `androidMaps`, `androidPush`, `iosMaps` — what the store builds of this version contain. |

## Publishing an update

From `apps/mobile`, on `main`, with everything committed:

```
npm run update:production -- "Fix the leave form's date picker"
```

`npm run update:preview -- "..."` sends to internal preview builds instead.

The script (`scripts/publish-update.mjs`):

- takes the server address and Supabase project from `eas.json`'s build
  profile and ignores any local `.env` (`EXPO_NO_DOTENV`), so an update can
  never point every phone at a laptop's dev server;
- takes the maps and push flags from `ota-flags.json` instead of keys the
  publishing computer doesn't have;
- refuses uncommitted changes, and production updates from any branch but
  `main`.

It needs the Expo account that owns the project (`npx eas-cli login`).

To undo a bad update: `npx eas-cli update:rollback` (or republish the
previous commit). Phones pick it up on their next start.

## Checking which code a phone is running

Menu → scroll to the bottom. Two lines (text can be selected and copied):

```
v1.0.0 (5) · 892aa77
Update 3f9a1c2e · 4 Dec, 11:45
```

- `v1.0.0 (5)`: the store build's app version and build number (Android
  versionCode). An update never changes these.
- `892aa77`: the git commit of the code that is running. A store build shows
  the commit it was built from; an update shows the commit it was published
  from (`app.config.ts` → `extra.gitCommit`, shown by `lib/build-info.ts`).
- Second line: `Update <id> · <time>` once an update has been downloaded and the
  app reopened (the id matches `eas update` output and the expo.dev Updates
  page); `Store build, no update installed` before that.

To test an update: publish it, open the app (it downloads in the background),
**close the app fully and open it again**, then compare the commit with
`git rev-parse --short HEAD` of what you published. An update is used from the
next start, so the first open after publishing still shows the old commit.

Phones need a build that contains this line (store build from the commit that
added it, or newer) before they can show it.

## What can go over the air, and what needs a store build

**OTA (no store release):** screens, text, layouts, styles, images bundled
in JS, business logic, API calls, bug fixes, new screens built only from
libraries already in the app.

**Store build AND a new `expo.version` (e.g. 1.0.0 → 1.1.0):**

- adding, removing or upgrading any library with native code (anything in
  `package.json` that isn't pure JavaScript), or the Expo SDK;
- anything in `app.json` / `app.config.ts` that changes the native project:
  permissions and their messages, plugins, icons, splash, bundle id,
  background modes, `blockedPermissions`;
- a new Google Maps key, Firebase file or other build secret — and then
  update `ota-flags.json` in the same commit;
- the app's own native modules (`apps/mobile/modules/`).

Bump the version whenever native code changes. Phones on the old version
then stop receiving new updates (they keep working) until they install the
new store build, which is what keeps an update from calling native code a
phone doesn't have.

## Store rules this stays inside

- **Apple** (App Review Guideline 2.5.2 and the Developer Program License
  Agreement §3.3.1(B)): downloaded code may fix and improve the app but must
  not change its primary purpose, add a different kind of app, or switch on
  features that review didn't see. New *major* features go through a store
  build and review.
- **Google Play** (Device and Network Abuse policy): updates may only come
  through Play or as interpreted JavaScript like this; no downloaded native
  code.
- Anything that changes what data the app collects needs the Play Data
  safety form and Apple's App Privacy answers updated first — OTA or not.
