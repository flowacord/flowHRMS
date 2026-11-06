# FlowHRMS — Google Play location declarations (background location + location foreground service)

Version: 1.1 | Date: 5 November 2026; D12 decided 6 November 2026 | Covers: Android app `com.flowhrms.app` (Expo, `apps/mobile`), route tracking per ROUTE-TRACKING.md v1.2.

This file holds what to paste into Play Console, the demonstration video script, the device checklist for the release build, and the gaps found in the code that should be closed before submitting. Google's pages change; re-read the sources in §1 on the day you submit.

---

## 1. What Google asks for (researched 5 Nov 2026)

### 1.1 Background location (`ACCESS_BACKGROUND_LOCATION`)

Source: Play Console Help, "Understanding location in the background permissions" — https://support.google.com/googleplay/android-developer/answer/9799150

- **Where:** Play Console → App content → Sensitive app permissions → Start → Location permissions. The form appears because the app targets SDK 29+ and declares `ACCESS_BACKGROUND_LOCATION`.
- **What the form asks:**
  1. The main purpose of the app.
  2. **One** location-based feature that needs background access, and why it can't work without it. Naming more than one feature leads to rejection. Approval covers the whole app.
  3. A link to a short demonstration video.
  4. Test credentials (in **App access**) if the feature is behind a sign-in. Expired or wrong credentials fail the review.
- **Core functionality test:** background location only if it is needed for the app's core functionality (its main purpose). The feature must be prominently documented and promoted in the store description. It must give a significant user benefit. Reviewers weigh whether users would expect it and whether the same experience is possible without it. Never only for ads or analytics. Location data may never be sold.
- **Foreground service vs background:** a foreground service (FGS) can be acceptable, but it must start as a continuation of an in-app, user-initiated action and end as soon as that use case is complete. If the FGS use amounts to background location, the background location rules apply anyway.
- **Prominent disclosure:**
  - In the app, during normal use, **before** the runtime permission prompt. Not hidden in a menu or settings. Not only in the privacy policy or terms.
  - Describes the data accessed and how it is used and/or shared.
  - Must contain the word **"location"** and one of **"background"**, **"when the app is closed"**, **"always in use"** or **"when the app is not in use"**.
  - Lists every feature that uses background location.
  - Google's suggested sentence: "[This app] collects location data to enable [feature], [feature], & [feature] even when the app is closed or not in use."
  - Not combined with unrelated disclosures. Required wording must be immediately visible.
- **Video:**
  - **Aim for 30 seconds or less.**
  - Must show: the in-app steps to reach and turn on the feature, the prominent disclosure, the runtime permission prompt, and the feature working **from the background** (app not in use).
  - Must show the Android app, not another platform.
  - **Hosting:** YouTube preferred (unlisted is fine). A Google Drive link to an MP4 is also accepted. It must be viewable by the reviewer without asking for access.
- **Privacy policy:** active URL (not a PDF), linked from the store listing and inside the app, and it must describe location use and who it is shared with. FlowHRMS: `https://hrms.flowacord.com/privacy-policy` already covers route tracking (`apps/web/src/app/(legal)/privacy-policy/page.tsx:222-236`).

Source: Play Console Help, "Prominent disclosure and consent" (User Data policy guidance) — https://support.google.com/googleplay/android-developer/answer/11150561

- The disclosure is shown right before the permission request. The ideal place is the step where the user is sent to Android Settings to grant it.
- **Explicit consent:** a clear "Agree"-type label (Google warns against "Allow access" and "Got it"). At least two options: one grants, one declines but allows granting later ("Not now" or "Skip" is fine). Always a way to cancel. Must not look like Android system UI.
- If the user declines: degrade gracefully, let them keep using the app, and limit repeat prompts.
- Content: why (the main purpose of the disclosure), what data, how it's used. Plain language, about a 13-year-old's reading level.
- **Video content for the declaration:**
  1. Opening the app.
  2. The flow to the disclosure, showing the whole text (scroll slowly).
  3. The flow when the user agrees.
  4. The flow when the user declines, and how the disclosure comes back.
  5. The core feature in use, with captions or voice-over if it isn't obvious.

### 1.2 Foreground service type `location` (`FOREGROUND_SERVICE_LOCATION`)

Sources:
- Play Console Help, "Understanding foreground service and full-screen intent requirements": https://support.google.com/googleplay/android-developer/answer/13392821
- Preview of the update effective 27 Jan 2027: https://support.google.com/googleplay/android-developer/answer/16965181
- Policy, "Permissions for Foreground Services" (Device and Network Abuse): https://support.google.com/googleplay/android-developer/answer/16559646
- Android docs on service types: https://developer.android.com/develop/background-work/services/fgs/service-types#location

- **Where:** Play Console → Policy → App content → Foreground service permissions. Required because the app targets Android 14+ (targetSdk 36) and declares `FOREGROUND_SERVICE_LOCATION`.
- **What the form asks, for each FGS type:**
  1. A description of the app functionality that uses it.
  2. The user impact if the task is deferred or interrupted (paused or restarted) by the system.
  3. A link to a video demonstrating the feature.
  4. A use case, picked from a list or typed in.
- **Use cases listed for `location`:**
  - "Background Location Updates: User-initiated location sharing" (examples: Find My Friend, vehicle activity tracking). The video must show the user triggering the location-sharing feature.
  - "Background Location Updates: Navigation" (driving navigation, ride tracking).
  - "Geofencing", which is **removed as an approved FGS use case from 27 Jan 2027**.
  - The list is non-exhaustive.
  - **FlowHRMS picks "User-initiated location sharing":** the employee starts it by tapping Check in, after agreeing.
- **Policy criteria:** the FGS use must:
  - give a feature that benefits the user and is relevant to core functionality;
  - be **initiated by the user or be user-perceptible** (for example, a clear and accurate notification);
  - **be able to be terminated or stopped by the user**;
  - be impossible for the system to interrupt or defer without hurting the user experience;
  - **run only as long as needed** for the task.
- **Android runtime rules:**
  - The user must have location services on and the app must hold fine or coarse location.
  - A `location` FGS can't be started while the app is in the background unless `ACCESS_BACKGROUND_LOCATION` is granted.
  - From Android 13, if notifications are denied, the FGS notice shows only in the Task Manager, not the notification drawer (https://developer.android.com/develop/ui/views/notifications/notification-permission#exemptions).
  - From Android 14, users can swipe away ongoing FGS notifications, except when the phone is locked or through "Clear all" (https://developer.android.com/about/versions/14/behavior-changes-all#non-dismissable-notifications).
- **Video:** Google gives no length. It must show the steps the user takes in the app to trigger the feature. The same video can serve both declarations if it shows the trigger, the disclosure, the prompts and the notification.

### 1.3 Character limits

Google's help pages do **not** publish character limits for any of these fields; the Play Console form shows a live counter. Every answer below is kept **under 500 characters** (counts given), which fits the counters seen on these forms. If the live counter shows a lower limit, use the "short" variant given with each answer.

### 1.4 Also due (not asked, but it lands in the same place)

- **Precise location declaration (new):**
  - Covers all apps that request `ACCESS_FINE_LOCATION`. The declaration is available from November 2026 and becomes **mandatory on 27 January 2027** (30-day self-extensions possible). Source: https://support.google.com/googleplay/android-developer/answer/17033915
  - It asks which user-facing features need precise location (from a list), and why approximate location or the Location Button isn't enough.
  - For FlowHRMS:
    - "Live tracking" for route tracking.
    - "User location tagging" for check-in/out and field-visit taps. A position within the workplace radius (D-P2-03, 200 m) can't be judged from approximate location, which is 1–3 km.
  - From targetSdk 37 (Android 17), one-time precise reads (check-in, field-visit taps) must use the Location Button. The app targets 36 today.
- **Monitoring apps (stalkerware policy) — FlowHRMS declares itself an employee monitoring app (D12, decided 6 Nov 2026):**
  - Apps that send a person's data to an enterprise "for monitoring purposes" must be built and marketed for enterprise management of employees. They must:
    - carry `<meta-data android:name="isMonitoringTool" android:value="enterprise_management"/>` in the manifest of every version code on every track (done: `apps/mobile/plugins/withMonitoringToolFlag.js`);
    - show a persistent notification and a unique icon;
    - disclose the monitoring and tracking in the store description;
    - give prominent disclosure and get consent under the User Data policy.
  - Full requirements and the Play Console steps are in D12.
  - Sources: https://support.google.com/googleplay/android-developer/answer/9888380 (Stalkerware section) and https://support.google.com/googleplay/android-developer/answer/12955211 ("Use of the isMonitoringTool Flag")
- **Store description:** must "prominently document and promote" route tracking (background-location requirement) and, because of D12, disclose every monitoring and tracking feature. Use the paragraph in D12, step 2.
- **Data safety:** the full, decided answers are in `docs/md/PLAY-DATA-SAFETY.md` §8. For route tracking: Precise location collected, required (check-in needs it; the route itself is optional), shared (only the field-visit leg ends sent to Google's Routes API — route points are not); Fitness info collected, optional, not shared. The public page `/data-safety` has a "Route tracking and monitoring" section.

---

## 2. Ready-to-paste answers — background location declaration

The answers below describe the behaviour **after** the High fixes in §6 (D1–D4). Those fixes are in the code as of 5 Nov 2026 (see each item); the answers become true once that code is deployed (website first, then the new app build) and checked on a phone with §5. Don't submit before then.

### 2.1 Main purpose of the app (286 characters)

Names the app's category as employee management, to match the `isMonitoringTool` = `enterprise_management` flag (D12).

```text
FlowHRMS is an HR and attendance app for businesses (employee management). Employees check in and out of work, mark field visits, apply for leave, claim expenses and see payslips. Managers approve requests and see their team's attendance, field work and, where switched on, work routes.
```

### 2.2 The one feature that needs background location: description (437 characters)

```text
Work route tracking for field staff (optional). When a company switches it on for an employee and the employee agrees in the app, FlowHRMS records the employee's location from the moment they check in until they check out, including while the app is closed, so the employee and their manager can see the day's route, distance and stops. A notification shows the whole time. Recording stops at check-out. Check-in itself works without it.
```

Short variant (244):

```text
Optional work route tracking: once the company switches it on and the employee agrees, FlowHRMS records location from check-in to check-out, even with the app closed, to show the day's route, distance and stops. A notification shows throughout.
```

### 2.3 Why background location is essential to the core functionality (474 characters)

```text
Field staff travel between customer sites all day with the phone in a pocket and the app closed. The route, distance and stops can only be recorded if location is collected while the app is not on screen; foreground-only access would record nothing between check-in and check-out, which is the whole feature. Positions are needed every few seconds while moving, so periodic background jobs can't do it. It is never used for ads or analytics, and location data is never sold.
```

Short variant (228):

```text
Field staff work with the app closed. Without background access nothing is recorded between check-in and check-out, which is the whole feature. Positions are needed every few seconds while moving. Never used for ads; never sold.
```

### 2.4 When it starts and stops (458 characters)

```text
Starts only when an enrolled employee who has agreed taps Check in. Stops when they tap Check out, when the company's automatic check-out closes the day, when the company switches tracking off for them, when they withdraw consent, or when they sign out. It never runs before check-in, after check-out or on days off. A persistent notification "Route sharing is on" shows for the whole time it records, and the app shows "Route sharing on" on the home screen.
```

Short variant (218):

```text
Starts at Check in (enrolled and agreed only). Stops at Check out, automatic check-out, company switch-off, consent withdrawal or sign-out. Never before check-in or after check-out. A notification shows the whole time.
```

### 2.5 User benefit (407 characters)

```text
Employees get a fair, automatic record of their working day: the distance travelled for reimbursement, visits that line up with where they really were, and proof of time spent on the road, without logging each trip by hand. They see their own route exactly as their manager does. Points are deleted after 60 days. Refusing never stops anyone checking in; their manager just sees that the route isn't shared.
```

### 2.6 If the form has a single feature box only

Paste 2.2, then 2.4's short variant, if the counter allows. Otherwise paste 2.2 alone; the video shows the rest.

### 2.7 App access (test credentials)

- Use a test employee of **`demo-co`** or **`sunrise-traders-sample`** only. Never a real customer's account.
- Type the email and password **directly into Play Console → App content → App access**. Never put them in this file, the video, a screenshot or a commit.
- Add these instructions for the reviewer: "Sign in, tap Check in on the home screen, then agree on 'Share your work route'. Route tracking is already switched on for this account. Check out to stop."
- Before submitting, confirm that the account is enrolled and has no open day.

---

## 3. Ready-to-paste answers — foreground service, type `location`

**Use case:** Background Location Updates: User-initiated location sharing.

If a free-text use case is needed (61 characters):

```text
User-started work-shift route sharing (check-in to check-out)
```

### 3.1 Description of the functionality / the task (441 characters)

```text
Work route recording for field staff. After an employee who has agreed taps Check in, FlowHRMS starts a location foreground service that records their route until they tap Check out or the day is closed. It shows a persistent notification, "Route sharing is on: FlowHRMS records your work route until you check out", and stops, with its notification, at check-out. The employee sees their own route in the app, exactly as their manager does.
```

### 3.2 Why it must be a foreground service (460 characters)

The form has no box with this title. Paste it after 3.1 if the counter allows, or use it in 3.3's place if the form asks "why FGS".

```text
Positions must be taken every few seconds, all working day, while the employee works with the app closed. WorkManager and alarms run at most every 15 minutes and are deferred in Doze, which would draw straight lines across the city instead of the road taken. A foreground service with a visible notification keeps the GPS fixes coming and tells the employee at all times that recording is on. It is started by the employee's own Check in and ends at Check out.
```

### 3.3 User impact if the task is deferred or interrupted (439 characters)

```text
The route would have holes. Location can't be collected later: if the system pauses or delays the service, nothing is recorded for that time, so the day's distance is under-counted, field visits can't be matched to where the employee really was, and their manager sees a "nothing received from the phone" gap. The employee then has to explain the gap by hand. If the service is restarted, recording resumes, but the missed stretch is lost.
```

### 3.4 Video link

Use the same unlisted YouTube video as the background location declaration (§4). It shows the user triggering the feature (Check in), the notification, and the service ending at Check out.

---

## 4. Demonstration video — shot-by-shot script

**Target:** Google asks to "aim for 30 seconds or less" for background location. Make two cuts from one recording:

- **Cut A, about 30 s, for the declarations:** shots marked ★.
- **Cut B, about 2 min, full walkthrough:** all shots. Upload as a second unlisted video. Paste Cut A's link in both forms, and put Cut B's link in the reviewer notes (App access → instructions) for anyone who wants the full flow.

**Setup, before recording:**

- **Data:**
  - Test company **`demo-co`** (or `sunrise-traders-sample`) only. No real customer names, routes or places.
  - Two test employees: E1 agrees, E2 declines.
  - A test admin (Owner/Admin of the same test company).
  - Neither employee has an open day. E1 has never granted location to the app (uninstall/reinstall, or clear app data), so every system prompt appears.
- **Phone:**
  - A real phone on Android 14 or newer, running the **release build** from Play internal testing (not a dev build).
  - Language English, Do Not Disturb off, notifications allowed for FlowHRMS.
  - Status bar clean, no personal notifications visible.
- **Web:**
  - Desktop browser at `https://hrms.flowacord.com`, already signed in as the test admin.
  - Sign in off camera. Never film a password field, an email inbox or a magic link.
- **Recording:**
  - Screen recorder on the phone (Quick Settings → Screen record) and on the desktop. Edit the two together.
  - Burn in English captions; a voice-over is optional.

| # | Time | Device | Action | On screen / caption |
|---|---|---|---|---|
| 1 ★ | 0:00–0:02 | — | Title card | "FlowHRMS: optional work route tracking, check-in to check-out. Test company, test accounts." |
| 2 | 0:02–0:10 | Web | Settings → Field visits. Switch on **Route tracking** ("Record the route of people we switch on"). Save. | Caption: "1. The company switches route tracking on." Show the helper text. |
| 3 | 0:10–0:18 | Web | Field visits → Routes → **Who's tracked** → switch on test employee E1. Toast: "…recorded from their next check-in, once they agree on their phone." | Caption: "2. …for chosen employees only." |
| 4 ★ | 0:18–0:22 | Phone | Open FlowHRMS (signed in as E1). Home screen with the check-in card. | Caption: "3. The employee opens the app." |
| 5 ★ | 0:22–0:27 | Phone | Tap **Check in**. System prompt: "Allow FlowHRMS to access this device's location?" Choose **Precise** and **While using the app**. Check-in succeeds. | Caption: "Check-in uses location while the app is open." |
| 6 ★ | 0:27–0:40 | Phone | **Share your work route** opens by itself. Scroll **slowly** through all of it: the lede ("…collects your location in the background — even when the app is closed — only between check-in and check-out"), then Only during work, What is recorded, Always visible, Who sees it, How long, Your choice. Hold 2 s on the lede. | Caption: "4. Prominent disclosure, before any background permission prompt." |
| 7 ★ | 0:40–0:42 | Phone | Tap **Agree and turn on**. | Caption: "The employee agrees." |
| 8 ★ | 0:42–0:50 | Phone | Android opens **Location permission** settings for FlowHRMS. Select **Allow all the time**. Press Back. (On Android 10 this is a dialog with "Allow all the time" instead.) | Caption: "5. Android: Allow all the time." |
| 9 | 0:50–0:53 | Phone | Prompt "Allow FlowHRMS to access your physical activity?" Tap **Allow**. | Caption: "Optional: physical activity (steps). Refusing changes nothing else." |
| 10 ★ | 0:53–0:56 | Phone | Toast "Route sharing is on". Home shows the green **Route sharing on · Since 10:02 · until you check out** pill. | Caption: "Recording starts." |
| 11 ★ | 0:56–1:04 | Phone | Swipe up to Home, then swipe FlowHRMS away from Recents. Pull down the shade: notification **"Route sharing is on: FlowHRMS records your work route until you check out."** Lock the phone and walk for a minute (speed it up in the edit). Wake, pull down the shade again: still there. | Caption: "6. App closed: recording continues, with a notification the whole time." |
| 12 ★ | 1:04–1:12 | Phone | Open the app, tap the green pill. **My route**: the map with the line just walked, Live chip, timeline. | Caption: "7. The employee sees the route, exactly as the manager does." |
| 13 | 1:12–1:18 | Web | Field visits → Routes: E1's last position on the team map, open E1's day, Route card. | Caption: "The manager's view of the same route." |
| 14 ★ | 1:18–1:26 | Phone | Home → **Check out** → confirm. Pull down the shade: the notification is **gone**. Home: no route pill. | Caption: "8. Check out: recording stops and the notification disappears." |
| 15 | 1:26–1:40 | Phone | Sign in as E2. Check in. On **Share your work route**, tap **Not now**. Home shows the red pill "Route not shared · tap to fix". E2 is checked in normally. Tap the pill: the disclosure shows again. | Caption: "Declining never blocks check-in. The disclosure can be opened again from the home screen." |
| 16 | 1:40–1:55 | Web, then phone | **Withdraw consent.** Today: as E1, web Account → Privacy & consent → untick "Share my route from check-in to check-out…" → saved toast. Phone checked in as E1: open the app; the notification goes away and the pill disappears. After fix D4: show the in-app **Stop sharing my route** control instead. | Caption: "9. Withdraw consent any time; recording stops." |
| 17 | 1:55–2:00 | — | End card | "Recorded only from check-in to check-out. Points deleted after 60 days. Never sold, never used for ads." |

**Hosting:**

- Upload both cuts to YouTube as **Unlisted** (not Private, because the reviewer can't sign in to see it), with embedding allowed and no age restriction.
- Fallback: a Google Drive MP4 shared "Anyone with the link: Viewer".
- Paste the links in Play Console. Don't list them in public docs.

**Before you upload:** watch it frame by frame for passwords, real names, email addresses, phone numbers, other apps' notifications and home or office addresses. Blur anything found. Prefer filming the walk in a public place.

---

## 5. Verification checklist — final release build, real phone

Run on the **exact AAB/APK going to Play** (internal testing track), signed in as a test employee of `demo-co` or `sunrise-traders-sample`. Repeat the ★ rows on Android 14+ (the primary phone) and on an Android 10–13 phone if you can get one. Tick each row only when the actual result matches the expected one.

### 5.1 Build and manifest

| # | Step | Expected |
|---|---|---|
| B1 ★ | Play Console → App bundle explorer → the new bundle → Permissions, or `bundletool dump manifest --bundle app.aab`. | Has `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `ACTIVITY_RECOGNITION`, `POST_NOTIFICATIONS`. Exactly one service with `foregroundServiceType="location"` (`expo.modules.location.services.LocationTaskService`). No other FGS types. versionCode higher than the last upload. targetSdk 36. |
| B2 | Same manifest. | `RECEIVE_BOOT_COMPLETED` is present (expo-notifications, expo-task-manager, WorkManager). Check the reboot behaviour in R8. If D2's fix removes the task-manager boot action, it's absent from `expo.modules.taskManager.TaskBroadcastReceiver`. |
| B3 ★ | Same manifest. | `<meta-data android:name="isMonitoringTool" android:value="enterprise_management"/>` inside `<application>` (D12). Also `firebase_messaging_auto_init_enabled=false`, and no `USE_BIOMETRIC`, `USE_FINGERPRINT` or `BIND_GET_INSTALL_REFERRER_SERVICE` (PLAY-DATA-SAFETY.md §6, items 8–9). |

### 5.2 Permission sequence

| # | Step | Expected |
|---|---|---|
| P1 ★ | Fresh install. Sign in. Tap Check in. | Foreground prompt (Precise/Approximate + While using the app / Only this time / Don't allow). No background prompt yet. |
| P2 ★ | Grant Precise + While using the app. | Check-in succeeds. **Share your work route** opens **before** any background prompt. The lede contains "location", "in the background" and "even when the app is closed". |
| P3 ★ | Tap **Agree and turn on**. Android 11–16: | The Location permission **settings page** opens (no dialog). Options: Allow all the time / Allow only while using the app / Ask every time / Don't allow. |
| P3a | Same on **Android 10**: | A system **dialog** with "Allow all the time", "Keep allow only while using the app", "Deny". |
| P3b | Same on **Android 7–9** (minSdk 24): | No background step; the foreground grant already covers it. No activity prompt (not a runtime permission before Android 10). |
| P4 ★ | Choose **Allow all the time**, go Back. | Physical activity prompt (Android 10+). |
| P5 | Allow or deny activity. | Either way: toast "Route sharing is on", green pill, notification present. |
| P6 ★ | Repeat from P3, but leave "Allow only while using the app" and go Back. | Screen shows the warning "One more step: 'Allow all the time'" with **Open settings**. Home pill red: "Needs 'Allow all the time' · tap to fix". **No** notification, no recording. Check-in still valid. Manager's day view later shows the `BACKGROUND_DENIED` reason on the gap. |
| P7 | From P6, tap Open settings, choose Allow all the time, return. | Recording starts by itself (AppState listener), with the notification. |
| P8 ★ | At the disclosure, tap **Not now**. | Back to home, still checked in, red pill. No system prompt was shown. Check out and in again: the disclosure does **not** open by itself for 14 days (D10); the pill still opens it. |
| P9 | Deny foreground at check-in (Don't allow). | Check-in fails with "Location permission denied…" (check-in needs location; this is not route-specific). |
| P10 | Android 12+: grant **Approximate** only at P2, then Allow all the time. | After D8's fix (6 Nov 2026): no recording, no notification. Screen shows "Turn on Precise location" with Open settings; pill "Needs Precise location". Turn on precise in Settings, return: recording starts by itself. |
| P11 | Android 13+: notifications denied for FlowHRMS (Settings → Notifications off), then check in and agree. | After D5's fix (6 Nov 2026): after the location steps, Android's notification prompt shows (if it still offers it). Refuse: **no recording**, screen shows "Turn on notifications for FlowHRMS" with Open settings; pill "Needs notifications on…". Allow in Settings, return: recording starts with the notice in the shade. Also: mid-day, turn notifications off with the app closed. The next location batch stops recording and nothing more is stored. |

### 5.3 Recording lifecycle

| # | Step | Expected |
|---|---|---|
| R1 ★ | After agreeing: swipe the app away from Recents. | Notification "Route sharing is on" stays. Walk 5 min: points arrive (manager's map updates within about 3 min; Moving/Stopped status). |
| R2 ★ | Lock the phone for 15 min while walking. | Notification still listed on unlock. Route has no gap over 10 min. |
| R3 ★ | Android 14+: swipe the notification away while unlocked. | It disappears (an Android 14 change). Recording continues and the notice still shows in Task Manager. Note it; nothing to fix. |
| R4 ★ | Check out in the app. | Notification disappears **within seconds**. Pill gone. Manager's day shows "Day ended". No points after the check-out time. |
| R5 | Check in, then check out from the **web** (My attendance) instead of the phone, with the app closed. | Notification disappears at the phone's next upload (at most about 3–4 min, BATCH_EVERY_MS plus delivery). |
| R6 ★ | Company auto check-out: set the test company's rule so the shift ends 5 min from now, check in, close the app, wait 10 min without opening any attendance screen. | **Expected after D3's fix:** notification gone within about 4 min of the auto check-out time, and no points stored after it. **Today:** recording continues until someone opens attendance (D3). |
| R7 | Admin switches **Who's tracked** off for the employee mid-day (app closed). | Notification gone within about 4 min. |
| R8 ★ | Reboot the phone mid-day, don't open the app for 30 min. | **Expected after D2's fix:** no location collected and no notification until the app is opened. The gap is flagged. On opening, recording resumes with the notification. **Today, check whether** points arrive with **no** notification. If yes, that is D2 and a blocker. |
| R9 | Mid-day: Settings → Apps → FlowHRMS → Force stop. Wait 10 min. Open the app. | Nothing recorded while stopped. On open: recording resumes **with** the notification (if not, D2 part a). |
| R10 ★ | Mid-day: Menu → Sign out. | Notification gone immediately; nothing more is recorded; signing in as someone else sends nothing of the first person's (D1, fixed in code 5 Nov 2026). |
| R11 | Mid-day: withdraw consent (web Privacy & consent; or in the app after D4's fix). | Notification gone within about 4 min, or immediately for the in-app control. |
| R12 | Mid-day: Android 13+ Task Manager → **Stop** FlowHRMS. | Service and notification gone. On next app open the app restarts recording. After D4's fix, the in-app stop is the supported way. |
| R13 | Mid-day: turn off the phone's Location. | No points. Manager sees the gap with "location off" once the app reports it. Pill red "Your phone's location is off". |
| R14 | Mid-day: battery saver on. | Points continue (maybe sparser). A BATTERY_SAVER signal at most every 3 h. |
| R15 | Airplane mode for 20 min while walking, then back online. | Notification stays. Points taken offline upload later with their own times, so the gap doesn't show. |
| R16 | Day with no check-in. | No notification, no prompt, no points, all day. |
| R17 | Owner account checks in. | No disclosure, no recording ("Owners' routes are never recorded"). |

### 5.4 Disclosure content

| # | Step | Expected |
|---|---|---|
| C1 ★ | Read the disclosure at 200% font size (Android 14+). | All text reachable by scrolling. Buttons stay visible in the bottom bar. The lede shows first, without scrolling. |
| C2 | Compare with the privacy policy and data safety page. | Same facts: check-in to check-out, notification, 60 days, who sees it, physical activity optional. |

---

## 6. Discrepancies found, and suggested fixes

Severity:
- **High** means fix before submitting; a reviewer or user could see it break the declaration.
- **Medium** means it weakens a promise made in the disclosure.
- **Low** means tidy-up.

No app code was changed for the first version of this document. Fixes made since are noted under each item (D1–D4 on 5 Nov 2026; D12 on 6 Nov 2026).

### D1 — High — Signing out doesn't stop recording, and the queue survives for the next person

**Fixed in code, 5 Nov 2026:** `stopRouteSharingOnSignOut()` (`lib/route-tracker.ts`) runs first in `signOut` and on a refused session (`lib/auth-context.tsx`): it sends what is queued while the session works, stops recording and deletes the queue file. The location task also stops itself, keeping nothing, when no one is signed in (`hasSession()`, `lib/api.ts`). Verify with R10 on a phone.

- `apps/mobile/lib/auth-context.tsx:461-470` (`signOut`) unregisters push and clears the session, but never touches route tracking.
- `apps/mobile/lib/route-context.tsx:51-57` only resets the screen state when `isAuthenticated` turns false.
- After sign-out, the foreground service keeps running and recording. Each upload then fails without a token, and `flushRoute` keeps the fixes because only HTTP 400 drops them (`apps/mobile/lib/route-tracker.ts:256-258`). So the phone records indefinitely with nobody signed in.
- The queue file (`route-tracker.ts:45`) is then sent under the **next** person who signs in on that phone.

This breaks "stops at check-out" and the FGS rule "runs only as long as necessary".

**Fix:** add `stopRouteSharingOnSignOut()` to `route-tracker.ts`. It should:

1. report `STOPPED` with detail `signed_out`;
2. call `flushRoute(true)` while the token still works;
3. call `stopRecording()`;
4. delete `QUEUE_FILE` (and reset `motionAsked`).

Call it at the start of `signOut` (before `unregisterPush`/`clearSession`) and on any forced sign-out (session expired).

### D2 — High — After a reboot or app update, location can be collected with no notification, and the notification doesn't come back

**Fixed in code, 5 Nov 2026, two fences:** (1) `plugins/withoutTaskRestartOnBoot.js` replaces expo-task-manager's receiver with one that keeps only the location-delivery action, so nothing restarts on BOOT_COMPLETED / MY_PACKAGE_REPLACED; (2) `syncRouteTracking` restarts, in front and with its notification, a recording this app process did not start itself. Verify on a phone: reboot mid-day → no notification and no points until the app is opened; open it → notification back, recording resumes.

This is inferred from library source; confirm with checklist R8 and R9.

- **Reboot or update restarts the task without its service.**
  - expo-task-manager's receiver listens for `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED` (merged manifest `…/processReleaseMainManifest/AndroidManifest.xml:274-282`).
  - Its `TaskService` re-registers saved tasks in a fresh process (`node_modules/expo-task-manager/android/src/main/java/expo/modules/taskManager/TaskService.java:86-90, 550-588`).
  - For the location task, `didRegister` calls `startLocationUpdates()` and then `maybeStartForegroundService()` (`node_modules/expo-location/android/src/main/java/expo/modules/location/taskConsumers/LocationTaskConsumer.kt:56-60`).
  - That second call **returns without starting the service** when the app isn't in the foreground (`LocationTaskConsumer.kt:185-188`).
  - With "Allow all the time" granted, Android keeps delivering locations in the background. So the route keeps recording, more sparsely, with no notification. The disclosure promises "A notification stays on your phone the whole time it records" (`apps/mobile/app/route-consent.tsx:95`), and ROUTE-TRACKING.md §2.4 says the same.
- **Opening the app doesn't bring the notification back.** `syncRouteTracking` only restarts when not running, or when `OPTIONS_VERSION` changed (`apps/mobile/lib/route-tracker.ts:466-468`). `hasStartedLocationUpdatesAsync` is already true, so the service is never started.

**Fix:**

- **(a)** In `syncRouteTracking`, when `status.record` is true and the app is active, always call `Location.startLocationUpdatesAsync(ROUTE_TASK, …)` again with the same options. Re-registering runs `setOptions` → `maybeStartForegroundService()` while the app is in the foreground, so the notification is attached. Report `RESUMED` only when it wasn't running.
- **(b)** Stop background collection when no service is running: add a small config plugin that removes the `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED` actions from `expo.modules.taskManager.TaskBroadcastReceiver` (`tools:node="remove"` on those `<action>` elements). Then after a reboot or update nothing records until the app is opened. The server flags the gap, and (a) restarts recording with the notification.
- **(c)** Then re-run R8 and R9.

### D3 — High — Automatic check-out doesn't stop recording until someone opens attendance

**Fixed in code, 5 Nov 2026:** `routeStanding` (`apps/web/src/lib/route/service.ts`) settles the person's auto check-out first, so the next upload or status check closes the day at the shift end and answers "stop"; points after it land on no day. Tested in `src/tests/route-auto-checkout.test.ts`.

- The route endpoints decide "stop" from `routeStanding` → `openPunch` (`apps/web/src/lib/route/service.ts:65-97`). Neither calls `settleAutoCheckOuts`.
- Auto check-out is lazy and runs only from attendance screens and APIs:
  - `apps/web/src/app/api/v1/attendance/punch/route.ts:168`
  - `apps/web/src/app/api/v1/attendance/today/route.ts:86`
  - `apps/web/src/app/(admin)/admin/attendance/page.tsx:78`
  - `apps/web/src/app/(employee)/attendance/page.tsx:37`
  - `apps/web/src/lib/attendance/service.ts:143`
  - `apps/web/src/lib/attendance/actions.ts:572`
- A phone in a pocket with the app closed therefore keeps recording after the shift's auto check-out time. `ingestRoute` stores those points, because the punch is still open and `recordFor` uses `now` (`service.ts:165-172`). This goes on until someone opens attendance, or for up to 18 h (`MAX_OPEN_VISIT_HOURS`, `apps/web/src/lib/attendance/policy.ts:67`).

This breaks "Never after [check-out]" (`route-consent.tsx:89`) and the declared stop condition.

**Fix:**

- Call `settleAutoCheckOuts({ tenantId, timezone, membershipId, now })` at the start of `routeStanding`, so both `GET /route/status` and `POST /route/points` see the closed day and answer `stop`.
- As a belt-and-braces measure, have `recordFor` reject points later than the settled `checkOutAt`, which it already does once settled.
- Add a test: a point after the auto check-out time is rejected and the reply is `stop`.

### D4 — High — There is no way in the app to stop or withdraw route sharing, though the disclosure says there is

**Fixed in code, 5 Nov 2026:** `components/route/RouteSharingControl.tsx` on My route and on Privacy & consent: "Stop sharing my route" (with a confirmation) sends what was recorded with consent, withdraws the route consent (`withdrawRouteConsent()`), and stops recording; when off, "Turn on route sharing" opens the disclosure. Verify on a phone: the notification disappears at once.

- The disclosure says "Change it any time in Privacy & consent" (`apps/mobile/app/route-consent.tsx:98`). But the app's Privacy & consent screen says "To withdraw an optional consent, sign in at hrms.flowacord.com…" (`apps/mobile/app/consent.tsx:261` in the working tree, `:249` at HEAD).
- Nothing in the app calls `setRouteConsent(false)`, although the API supports it (`apps/web/src/app/api/v1/route/consent/route.ts:18-20`).
- The only in-app stop is checking out. If the user stops the app from Android's Task Manager, the app restarts recording on the next open (`route-tracker.ts:466`, "self-healing").
- The FGS policy requires the use to be one that "can be terminated or stopped by the user".

**Fix:**

- Add a **Stop sharing my route** control on My route (`apps/mobile/app/route-day.tsx`, self view, footer) and in Privacy & consent. It should call `setRouteConsent(false)` and then `refresh()`, so `syncRouteTracking` sees `no_consent` and stops at once.
- Change the disclosure line to point to where the control actually is.

### D5 — Medium — The notification may be invisible (Android 13+ with notifications denied)

**Fixed in code, 6 Nov 2026 (stricter than the fix below: no notification, no recording):** on Android 13+ route sharing never records unless notifications are allowed (`lib/route-tracker.ts`).
- `requestPermissions()` asks for notifications right after location, on the disclosure's "Agree and turn on" (creating the `default` channel first, so Android 13 shows its prompt).
- `permissionState()` has a new `notifications` state. When it is refused, the disclosure screen shows "Turn on notifications for FlowHRMS" ("Route sharing needs notifications so you can always see when your route is recorded…"). Its button asks again while Android still offers the prompt, and otherwise opens Settings (`Linking.openSettings()`). The home pill reads "Needs notifications on…".
- The disclosure's "Always visible" line says that route sharing needs notifications.
- The same check guards the background paths:
  - `startRecording()` refuses to start;
  - `syncRouteTracking()` stops a recording that is already running;
  - the location task stops and drops the batch if notifications were turned off while the app was closed.
- Each refusal is reported as `PERMISSION_DENIED` with detail `notifications_off`. The signal kinds are a Prisma enum, so the existing kind is reused and the server's zod schema is unchanged. The manager's gap text now reads "Location or notification permission was taken away" (`apps/web/src/lib/route/analyse.ts`).
- Check-in and check-out are unaffected.
- Verify with P11 on a phone.

- Notification permission is asked only by push registration (`apps/mobile/lib/push.ts:55-59`). If the user refused, the route flow never checks it.
- On Android 13+, the FGS notice then appears only in the Task Manager, not in the shade.
- That contradicts "Always visible" (`route-consent.tsx:95`) and weakens "user-perceptible".

**Fix:** in `turnOnRouteSharing` (`route-tracker.ts:474`), check `Notifications.getPermissionsAsync()`.

- If it isn't granted and can be asked: request it, with a line on the disclosure ("so you can always see when your route is recorded").
- If it can't be asked again: show the "needs" warning with Open settings.

Recording can still start, because the disclosure and consent already happened.

### D6 — Medium — The disclosure wording should say how data is shared, and who can see it

**Fixed in code, 6 Nov 2026** (`apps/mobile/app/route-consent.tsx`):
- **Lede:** "FlowHRMS collects your location data in the background to record your work route — even when the app is closed or not in use — only between check-in and check-out."
- **"Who sees it":** "You, your reporting manager, the head of your department, your company's owner and admins, and anyone else your company allows to see everyone's field visits."
  - This matches `loadTeamScope` (`apps/web/src/lib/field-visits/team.ts`): reporting manager, department head, and `fieldvisits.view`. Owner, Super Admin and Admin hold `fieldvisits.view` by default; a custom role can be given it.
- **New point, "Not sold, not for ads":** "Your location is never sold, never shared for advertising and never used for ads. It goes only to your company, through FlowHRMS. Flowacord, which runs FlowHRMS, processes it only to provide the service."
- **"How long":** takes the retention from the server (`retentionDays`, 60).
- Still to do: keep the privacy policy and data safety page saying the same thing.

- The lede (`route-consent.tsx:128-130`) meets Google's required words ("location", "in the background", "even when the app is closed") and states the purpose.
- It never says the data is **not** used for ads or sold, or that it goes only to the employer through FlowHRMS. Google's template asks for how it is "used and/or shared".
- "Who sees it" says "Your reporting manager, your department head and company admins" (`route-consent.tsx:96`). The actual audience is the person, their reporting manager, their department head **and anyone holding `fieldvisits.view`**, which can be a custom role (ROUTE-TRACKING.md §2.5).

**Fix:** reword two lines:

- Lede: "FlowHRMS collects your location data to record your work route **even when the app is closed or not in use**, only between check-in and check-out."
- "Who sees it": "Your reporting manager, your department head, and people your company allows to view field visits. It isn't sold or used for ads."

Keep the privacy policy and data safety page saying the same thing.

### D7 — Low — The "Physical activity" prompt can appear with no explanation

**Fixed in code, 6 Nov 2026:** `syncRouteTracking` no longer asks for anything.
- For people who turned sharing on before steps were recorded, `RouteTrackingProvider` (`lib/route-context.tsx`) first shows an in-app explanation while recording and in front: "Follow your route where GPS is weak?". It says steps are counted only while route sharing is on (check-in to check-out), to fill gaps where GPS can't reach, that it's optional, and that Android asks next.
- "Continue" then requests `ACTIVITY_RECOGNITION` (`askForMotion(true)`). "Not now" asks nothing.
- Either choice is remembered (`motionAsked`), so the explanation appears once.
- If the person refuses, recording continues without motion.
- `motionPermissionMissing()` (`lib/motion.ts`) skips the explanation when there would be no prompt: already allowed, Android 9 or older, or no motion module.
- The disclosure screen's own "Agree and turn on" path was already explained on that screen ("If you also allow Physical activity…").

- `syncRouteTracking` asks for `ACTIVITY_RECOGNITION` once for people who turned sharing on before v1.2 (`route-tracker.ts:459-465`).
- `syncRouteTracking` runs on sign-in and every time the app comes to the front (`route-context.tsx:58-61`). So a system prompt can pop up out of context, with no in-app rationale right before it.

**Fix:** for those people, push `/route-consent` (which already explains steps), or show a one-screen rationale ("Allow physical activity to follow your route where GPS can't reach; optional"), then ask.

### D8 — Low — Approximate-only location is treated as ready

**Fixed in code, 6 Nov 2026:** `permissionState()` and `requestPermissions()` now require precise location: `android.accuracy === 'fine'` (iOS: `ios.accuracy !== 'reduced'`). They return a new `precise` state rather than `foreground`, so the text can say exactly what to do.
- The disclosure shows "Turn on Precise location" with Open settings (`Linking.openSettings()`). The pill reads "Needs Precise location".
- `syncRouteTracking` stops a recording that is running if the person switches to Approximate mid-day.
- Reported as `PERMISSION_DENIED` with detail `approximate_only` (existing kind, no server schema change).
- Verify with P10.

- `permissionState` checks only granted / not granted (`route-tracker.ts:342-349`). If the user picked **Approximate** on Android 12+, recording runs on coarse fixes, and the route is useless and flagged.
- This isn't a Play issue.

**Fix:** treat `fg.android?.accuracy !== 'fine'` as a `foreground` need, with the text "Turn on Precise location".

### D9 — Low — The app.json permission strings: Android doesn't show them, and one is incomplete

**Fixed in code, 6 Nov 2026** (`apps/mobile/app.json`): `locationWhenInUsePermission` and `NSLocationWhenInUseUsageDescription` now say "FlowHRMS uses your location when you check in or out and when you mark a field visit, to confirm where you were. If your company tracks your route and you agree, it also records your route between check-in and check-out."
- The two "Always" strings add "and you agree", plus the check-in / field-visit use.
- On Android, the in-app disclosure covers this. Its "What is recorded" line now adds: "Separately, checking in or out records where you are at that moment, and so does marking a field visit if you allowed it."

- The `expo-location` plugin strings (`apps/mobile/app.json:64-66`) and `ios.infoPlist.NSLocationWhenInUseUsageDescription` (`app.json:15`) are **iOS** usage descriptions. Android's system prompts use fixed OS text, so on Android the in-app disclosure is the only explanation. That is fine and expected.
- The "Always" strings match the route behaviour.
- The when-in-use string says "when you check in or out" only. Foreground location is also used for field-visit taps (`apps/mobile/lib/field-visits-api.ts:123-129`) and for route recording.

**Fix (for iOS correctness):** "FlowHRMS uses your location when you check in or out and when you mark a field visit, to confirm where you were."

- `isIosBackgroundLocationEnabled: true` (`app.json:69`) is an App Store question, outside this document.

### D10 — Low — The disclosure comes back at every check-in after a refusal

**Fixed in code, 6 Nov 2026:** "Not now" on the disclosure is remembered in SecureStore, keyed per user and company (`flowhrms_route_not_now_<userId>_<tenantId>`, `lib/route-context.tsx`).
- After "Not now", check-in doesn't open the disclosure again for **14 days**. Then it may open once more at a check-in.
- Meanwhile the red pill and "Turn on route sharing" (Privacy & consent, My route) still open it at any time.
- Only the "Not now" button counts. Backing out of the screen doesn't.
- Verify with P8: tap Not now, check out and in again within 14 days, and the disclosure should not open by itself.

- `afterCheckIn` pushes `/route-consent` whenever the state is `needs` (`route-context.tsx:66-69`). That is once per check-in, so at most once a day, and it never repeats the **system** prompt: "fix" opens Settings (`route-consent.tsx:78-86`).
- This is within Google's "limit repeat prompts".
- **Optional:** after two "Not now"s, stop auto-opening it and rely on the red pill.

### D11 — Info — How fresh the merged manifest is

- `apps/mobile/android/app/build/intermediates/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml` was written **2026-11-03 23:14:44 +0530**. That is 50 s after commit `d35b1d7` (23:13:54), the last commit touching `app.json`, `package.json`, `modules/` or `lib/route-tracker.ts`. No later commit and no uncommitted change touches those files, so the permission and service set it shows is probably still current:
  - `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `ACTIVITY_RECOGNITION`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`;
  - `LocationTaskService` with `foregroundServiceType="location"` at line 242.
- It is a **local, gitignored prebuild output**, not the build Play will receive:
  - it shows `versionCode="1"`;
  - there is no APK or AAB under `build/outputs`.
- Check the uploaded bundle (checklist B1) and not this file.

### D12 — Decided 6 Nov 2026 — declare FlowHRMS as an employee monitoring app

**Decision (owner, 6 Nov 2026):** FlowHRMS is declared to Google Play as an enterprise employee monitoring app (`isMonitoringTool` = `enterprise_management`).

**Why it applies.** Route tracking sends an employee's location to their employer. Play's Stalkerware and Monitoring Applications policy allows that only in apps "exclusively designed and marketed" for parents monitoring children or for "enterprise management for the monitoring of individual employees", and only with the flag. Not declaring it risks a rejection ("missing isMonitoringTool flag").

**What Google requires (re-read 6 Nov 2026), and where FlowHRMS stands:**

| Requirement (Developer Program Policy → Stalkerware; "Use of the isMonitoringTool Flag") | FlowHRMS | Status |
|---|---|---|
| Built and marketed for enterprise management of employees; never used to track anyone else (a spouse, another adult) | An HR and attendance app a company gives its employees. Route tracking works only for members of a company, and only when the company switches it on for that person (`apps/web/src/lib/route/service.ts`) | Done (store listing must say so — step 2) |
| `isMonitoringTool` meta-data in the manifest of **all version codes across all tracks**, value matching the listing's category | `<meta-data android:name="isMonitoringTool" android:value="enterprise_management"/>` added by `apps/mobile/plugins/withMonitoringToolFlag.js` (in `app.json` plugins; checked with `npx expo config --type introspect`). Note the name is `isMonitoringTool` — not `com.google.android.gms.isMonitoringTool`, as an earlier draft of this file said | Done in config; takes effect in the next EAS build. Any older bundle still active on any track (internal, closed, open testing) must be replaced |
| Must not present itself as a spy or secret surveillance tool | No such wording in the app | Owner: keep "spy", "secret", "hidden", "track your spouse" etc. out of the listing, screenshots and ads |
| Must not hide or cloak tracking, or mislead users about it | Launcher icon always present; no code hides the icon or the app (no `setComponentEnabledSetting`); the disclosure states what is recorded and who sees it | Done |
| Persistent notification "at all times when the app is running", and a unique icon that identifies the app | "Route sharing is on: FlowHRMS records your work route until you check out" stays for the whole recording, on the app's own notification icon; recording needs notifications allowed (D5 fix, `route-consent.tsx` "Always visible"); nothing records after a reboot until the app is opened in front with its notification (D2) | Done for the monitoring feature. Residual risk below |
| Disclose monitoring or tracking functionality in the Google Play store description | — | **Owner to do** — step 2 |
| Prominent disclosure and consent (User Data policy) | `app/route-consent.tsx` before any background prompt; "Agree and turn on" / "Not now"; consent stored server-side | Done |
| User can stop it (FGS policy) | "Stop sharing my route" on My route and in Privacy & consent (`components/route/RouteSharingControl.tsx`); check-out also stops it | Done |
| Legal in each country targeted | India (DPDP Act 2023): consent-based, employer as data fiduciary | Owner / lawyer to confirm |

**Residual risk — "persistent notification at all times when the app is running".** Read literally, this could mean a notification whenever any FlowHRMS process runs (for example when a push arrives). FlowHRMS shows it whenever the monitoring feature runs, which is the only time location goes to the employer; when it isn't recording, the app collects nothing in the background for monitoring. If a reviewer asks, reply with the text in step 5. Only if the reviewer still insists would the app need a notification at every check-in for tracked people even before consent — don't build that unless asked.

**Effect on users:** Google Play Protect may tell people that a monitoring app is installed. The public `/data-safety` page now explains this (section "Route tracking and monitoring"). Recommended (not done): add the same explanation to the app's Help screen (`apps/mobile/app/help.tsx`) so employees who see the Play Protect notice find an answer in the app.

#### Play Console steps

1. **Build.** Build the AAB on EAS from a tree that includes the `app.json` change. Upload it to internal testing and check B3 (App bundle explorer → the bundle → Manifest / Permissions, or `bundletool dump manifest --bundle app.aab | grep isMonitoringTool`). Make sure no earlier bundle without the flag stays active on any track: release the new one on every track that has an older one, or halt/retire those releases.
2. **Store listing.** Play Console → Grow users → Store presence → Main store listing (and every custom store listing / translation):
   - App category (Store settings): **Business**.
   - Short description (≤ 80 characters), suggested: `HR, attendance and employee management, with optional work route tracking.` (74)
   - Full description: add this paragraph, near the top (it doubles as the background-location "prominently documented" text):

```text
Employee monitoring and location features
FlowHRMS is an employee management app that businesses give their employees. It uses location in these ways:
• Check-in and check-out record where the employee is at that moment, to confirm the place of work, and note if a fake-location app is in use.
• Field visits record the employee's location at each tap (Going out, Reached, End visit), if the employee allows it.
• Route tracking (optional): where the company switches it on for an employee and the employee agrees in the app, FlowHRMS records the employee's location from check-in to check-out, even when the app is closed, so the employee and their manager can see the day's route, distance and stops. If the employee allows Physical activity, steps and walking/driving are used to follow the route. A notification shows on the phone the whole time it records. The employee can stop it at any time in the app ("Stop sharing my route"). It never records before check-in, after check-out or on days off.
Location is never sold or used for advertising. FlowHRMS is declared to Google Play as an employee monitoring app.
```

3. **App content.** Play Console → Policy → App content:
   - **Target audience and content:** 18 and over only; the app is not designed to appeal to children.
   - **Data safety:** paste `docs/md/PLAY-DATA-SAFETY.md` §8.
   - **Sensitive app permissions → Location permissions:** paste §2 of this file. The "main purpose" (§2.1) names the same category as the flag ("employee management"; updated for D12).
   - **Foreground service permissions:** §3 of this file.
   - Google's help pages describe no separate App content form for monitoring apps: the declaration *is* the manifest flag, which Play checks against the listing. If Play Console shows a monitoring / stalkerware question (in App content, in the Policy status page, or in a review email), choose **Enterprise management / employee monitoring** and paste the text in step 4.
4. **Declaration text** (for any monitoring question or free-text box; 494 characters):

```text
FlowHRMS is an HR and attendance app that businesses give their employees; it is an enterprise employee management app (isMonitoringTool = enterprise_management). Its monitoring feature is optional route tracking: the company must switch it on for an employee and the employee must agree in the app. Location is recorded only from check-in to check-out, with a persistent notification, and the employee can stop it in the app ("Stop sharing my route"). It is never hidden, sold or used for ads.
```

5. **If a reviewer raises the persistent-notification rule** (reply text, 452 characters):

```text
FlowHRMS's only monitoring feature is route tracking. Whenever it records location for the employer, a foreground-service notification ("Route sharing is on") is shown with the app's icon, from check-in until check-out; recording needs notifications allowed and never starts in the background without it. When route tracking isn't running, the app sends no location or monitoring data. The employee can stop it at any time with "Stop sharing my route".
```

6. **Submit** the release only after the store listing change is published and the declarations are saved (§7).

### D13 — Info — The new precise-location declaration

See §1.4. Fill it in once Play Console shows it, and by **27 Jan 2027** at the latest:

- "Live tracking" for route tracking.
- "User location tagging" for check-in/out and field-visit taps.
- Why approximate isn't enough: the 200 m workplace radius check and street-level routes need fixes better than 1–3 km.

### Checked and compliant (no action)

- **The disclosure comes before the background request:**
  - Check-in asks only for foreground location (`apps/mobile/lib/location.ts:21`; field visits `field-visits-api.ts:123`).
  - After check-in, `afterCheckIn` opens the disclosure when anything is missing (`route-context.tsx:66-69`).
  - Background is requested only after **Agree and turn on** (`route-consent.tsx:65-76` → `route-tracker.ts:474-489` → `requestPermissions`, `route-tracker.ts:352-368`).
- **Incremental requests:** foreground first, then background, then activity recognition (`route-tracker.ts:353, 358, 485`). Activity is asked only after location is ready, and refusing it changes nothing (`apps/mobile/lib/motion.ts:45-55`).
- **Affirmative action and a decline option:** "Agree and turn on" / "Turn on route sharing" and "Not now" (`route-consent.tsx:156-167`). Consent is saved only on the tap (`route-consent.tsx:67-73`).
- **What happens on a deny:**
  - Foreground denied: signal `PERMISSION_DENIED` and the "Location is blocked" panel.
  - Background denied: signal `BACKGROUND_DENIED`, the "One more step" panel with Open settings, and an automatic retry when the user returns (`route-consent.tsx:53-63`).
  - Location off: `LOCATION_OFF`, with "Turn on location".
  - In every case, check-in stands (`route-tracker.ts:352-368`, `route-consent.tsx:101-118`).
- **Starts at check-in, from the foreground:** `startLocationUpdatesAsync` with `foregroundService` is called from the check-in flow while the app is open (`route-tracker.ts:370-402`; `app/(tabs)/index.tsx:178-188`, `app/(tabs)/attendance.tsx:217`).
- **Stops at check-out in the app:** `stopRouteSharingAtCheckOut` (`route-tracker.ts:492-499`; `index.tsx:167`, `attendance.tsx:218`).
- **Server-side stops:** company switch-off, person switched off, consent withdrawn and day closed all make the server answer `stop`, and the phone stops on its next upload (`apps/web/src/lib/route/service.ts:76-97, 238`; `route-tracker.ts:269-270, 438-443`). Points outside an open day are refused (`service.ts:165-172, 197-199`).
- **Notification text:** "Route sharing is on: FlowHRMS records your work route until you check out." (`route-tracker.ts:385-390`).
  - It is on a low-importance channel named after the app (expo-location `LocationTaskService.kt` `prepareChannel`). Tapping it opens the app.
  - `killServiceOnDestroy: false` keeps it running when the app is swiped away, which is the intended "even when the app is closed".
- **Only one FGS type** is in the merged manifest (`location`, line 242).
- **Privacy policy** describes route tracking, background location, physical activity and retention (`apps/web/src/app/(legal)/privacy-policy/page.tsx:222-236`). The data safety page lists route location and fitness info as optional (`apps/web/src/app/(legal)/data-safety/page.tsx:81-82, 104-105, 116`).

---

## 7. Submission order

1. Land D1–D4 (and preferably D5, D6). Bump `OPTIONS_VERSION` if recording options change. Build the AAB on EAS.
2. Upload to **internal testing**. Run §5 on a real Android 14+ phone (and Android 10–13 if available). Every ★ row must pass.
3. D12 is decided (6 Nov 2026): the `isMonitoringTool` flag is in `app.json` (plugin), so the build in step 1 carries it. Check B3.
4. Record the video (§4) on that build. Upload it unlisted.
5. Play Console:
   1. Update the store listing: category Business, short description and the full-description paragraph in D12, step 2.
   2. App access: test credentials, typed by the owner.
   3. Data safety.
   4. Location permissions declaration (§2).
   5. Foreground service permissions (§3).
   6. Precise location declaration when offered (§1.4).
6. Submit the release only after the declarations are saved. A background-location release without an approved declaration is blocked.
