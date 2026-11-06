# Google Play Data safety — form answers for FlowHRMS (com.flowhrms.app)

Checked 5 November 2026; the ten open decisions were settled on
**6 November 2026** (§6). Sources: the code in this repository, the release
manifest of the local build of 6 Nov 2026
(`apps/mobile/android/app/build/intermediates/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml`,
git-ignored build output), `npx expo config --type introspect` run on
6 Nov 2026 after the app.json changes below, and the SDK vendors' published
disclosures and terms. The public page `/data-safety`
(`apps/web/src/app/(legal)/data-safety/page.tsx`, facts in
`apps/web/src/lib/legal/play-pages.ts`) says the same thing. If one changes,
change the other — and the Play Console answers in §8.

Rule used for every judgement call: **when unsure, disclose.** Declaring a
data type, or a recipient as "shared", that turns out not to be needed is
harmless; leaving out one that applies is a policy violation.

This replaces the "Data safety answers" table in
`docs/md/mobile/PLAY-LEGAL-PAGES.md`, which is out of date.

## 1. Google's definitions this relies on

Source: Play Console Help, "Provide information for Google Play's Data
safety section" — https://support.google.com/googleplay/android-developer/answer/10787469
(re-read 6 Nov 2026).

- **Collection** — transmitting data from your app off the user's device,
  including data sent by SDKs or libraries in the app, whether to you or to
  a third party. Data processed only on the device is not collected. Data
  the app *receives from your server and displays* is therefore not
  "collected" by the app.
- **Sharing** — transferring user data collected by your app to a third
  party (including from SDKs, and on-device transfers to another app).
  Not sharing:
  - transfers to a **service provider** — "an entity that processes user
    data on behalf of the developer" and on its instructions (building
    cross-customer profiles is not service-provider activity);
  - transfers for **legal** purposes (legal obligation, government request);
  - transfers based on a **specific user-initiated action** where the user
    reasonably expects the data to be shared, or based on a prominent
    in-app disclosure and consent that meets the User Data policy;
  - **fully anonymised** data.
- **Ephemeral** — kept only in memory, no longer than needed for the
  request. Still answered in the form, but not shown on the listing.
- **Optional** — "includes the ability to opt into or opt out of data
  collection". If the app's primary functionality requires the data type,
  declare it required.
- **IP addresses** — no category of their own: "disclose your collection,
  use and sharing of IP addresses based on their particular use". Location
  inferred from IP must be declared as location.
- **Approximate location** — "an area greater than or equal to 3 square
  kilometers".
- **Financial info** — "User payment info: information about a user's
  financial accounts such as credit card number"; "Other financial info:
  … such as user salary or debts".
- **Health info** — "information about a user's health, such as medical
  records or symptoms".
- **Device or other IDs** — "identifiers that relate to an individual
  device, browser or app".

SDK vendor disclosures and terms used:

- Firebase (FCM, Installations): https://firebase.google.com/docs/android/play-data-disclosure and https://firebase.google.com/support/privacy ("Google is generally a data processor… processes personal data on their behalf"); "Prevent auto initialization": https://firebase.google.com/docs/cloud-messaging/android/client.
- Maps SDK for Android: https://developers.google.com/maps/documentation/android-sdk/play-data-disclosure (request metadata, IP address, a pseudonymous Maps SDK identifier and SDK crash stack traces collected by default "to maintain and improve Google services"; map interaction events such as panning and zooming; "you are solely responsible for deciding how to respond"). Google Maps APIs are **Controller Services** under the Google Maps Controller-Controller Data Protection Terms (https://business.safety.google/services/): Google is an independent controller, not Flowacord's processor.
- Google Play services base SDKs: https://developers.google.com/android/guides/play-data-disclosure (no section for play-services-location / Activity Recognition).
- Expo push: https://docs.expo.dev/push-notifications/faq/ (contents held "only in memory and in message queues, not in databases") and https://expo.dev/privacy ("we may collect the end-users' push tokens, if you are utilizing Expo's push notification service"; data used "to administer our Services, including … data analytics, testing, research"). Neither calls Expo a processor; no Expo DPA is on record.

## 2. What is in the release build

`apps/mobile/app.json`, `apps/mobile/app.config.ts`, the merged release
manifest and the introspected config:

- **Permissions:** `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE(_LOCATION)`, `CAMERA`, `ACTIVITY_RECOGNITION` and `com.google.android.gms.permission.ACTIVITY_RECOGNITION`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `c2dm.RECEIVE` (FCM), `INTERNET`, network/Wi-Fi state, `WAKE_LOCK`, `VIBRATE`, launcher-badge permissions.
- **Blocked (`android.blockedPermissions`, `tools:node="remove"`):** `RECORD_AUDIO`, `READ/WRITE_EXTERNAL_STORAGE`, `SYSTEM_ALERT_WINDOW`, `READ_MEDIA_IMAGES/VIDEO/AUDIO`, and since 6 Nov 2026 `USE_BIOMETRIC`, `USE_FINGERPRINT` and `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE` (§6, item 9). Verified with `npx expo config --type introspect`.
- **Motion module compiled in:** `apps/mobile/modules/flowhrms-motion/expo-module.config.json` registers `FlowhrmsMotionModule` for Android; its `ActivityReceiver` is in the merged manifest. It depends on `play-services-location:21.0.1` (`modules/flowhrms-motion/android/build.gradle:19`).
- **Firebase Cloud Messaging compiled in** (expo-notifications → `firebase-messaging:25.0.1`): `ExpoFirebaseMessagingService`, `FirebaseInstanceIdReceiver`, `FirebaseMessagingRegistrar`, `FirebaseInstallationsRegistrar`, `FirebaseInitProvider`, `datatransport`. Since 6 Nov 2026 the manifest has `firebase_messaging_auto_init_enabled=false` and `firebase_analytics_collection_enabled=false` (`apps/mobile/plugins/withoutFirebaseAutoInit.js`, §6 item 8), so no Firebase installation ID or token is created until the app asks for a push token. No Firebase Analytics, Crashlytics or other analytics/crash SDK.
- **Monitoring flag:** `<meta-data android:name="isMonitoringTool" android:value="enterprise_management"/>` (`apps/mobile/plugins/withMonitoringToolFlag.js`; PLAY-LOCATION-DECLARATIONS.md D12).
- **Google Maps SDK:** `react-native-maps` (`play-services-maps:19.1.0`) is installed and used on My route and Team routes (`components/route/RouteMapView.tsx`, `app/team-routes.tsx`). A map is drawn only when the build has `GOOGLE_MAPS_ANDROID_API_KEY` (`app.config.ts`, `MAPS_READY` in `RouteMapView.tsx`); without it the SDK is never started. `eas.json` sets no such variable for any profile, the local release build of 6 Nov 2026 has no `com.google.android.geo.API_KEY`, and the app's `.env.example` has none. It can still be set as an EAS environment variable on expo.dev, which cannot be checked from the repository (§6, item 1).
- **expo-updates** is present but disabled (`expo.modules.updates.ENABLED=false`).

## 3. Answers, question by question

### Data collection and security

| Question | Answer | Evidence |
|---|---|---|
| Does your app collect or share any of the required user data types? | **Yes** | §4 |
| Is all of the user data collected by your app encrypted in transit? | **Yes** | API `https://hrms.flowacord.com/api/v1` (`apps/mobile/eas.json`; plain http only in `__DEV__`, `lib/api.ts`); uploads to `https://api.cloudinary.com` (`lib/cloudinary-service.ts`); Supabase over HTTPS; Expo `https://exp.host`; FCM and the Maps SDK use Google's HTTPS endpoints |
| Do you provide a way for users to request that their data is deleted? | **Yes** | In app: Account → Delete account and Help → Delete my account (`apps/mobile/app/delete-account.tsx`) → `POST /data-requests`; web URL `https://hrms.flowacord.com/delete-account` |
| Account creation | The app lets people create an account (company sign-up) with email and password. Deletion URL: `https://hrms.flowacord.com/delete-account` | |

### Data types

"Shared" is **Yes** where a recipient may use the data for its own purposes
(Expo, Google Maps Platform — §5). Every other recipient is a service
provider acting on Flowacord's instructions, a user-initiated transfer, or
the employer the records are kept for (§6, item 7).

| Play data type | Collected | Shared | Ephemeral | Required / optional | Purposes (collected) | Evidence |
|---|---|---|---|---|---|---|
| **Location → Approximate location** | **Yes** (§6, item 4) | **Yes** — Google Maps Platform (field-visit road distance) | No | **Optional** (only if the person grants approximate location) | App functionality; Fraud prevention, security and compliance | `ACCESS_COARSE_LOCATION` is requested. With "Approximate" granted, check-in sends the coarse fix and the server refuses it unstored (accuracy > 100 m, `app/api/v1/attendance/punch/route.ts`); field-visit taps send and store it at any accuracy (`lib/field-visits-api.ts` `tapCoords`; `apps/web/src/lib/field-visits/taps.ts`); route tracking records nothing without precise location |
| **Location → Precise location** | Yes | **Yes** — Google Maps Platform | No | **Required** (check-in from the app needs it); route and field-visit location optional | App functionality; Fraud prevention, security and compliance | Check-in/out: `lib/location.ts` → `POST /attendance/punch` with latitude, longitude, accuracy, `isMocked`. Field-visit taps: `lib/field-visits-api.ts`. Route tracking (background, consent): `lib/route-tracker.ts`; server `app/api/v1/route/points/route.ts`. Admin "use current GPS" for a branch: `app/attendance-rules.tsx`. Shared: the server sends the start and end of each field-visit leg to the Google Routes API (`apps/web/src/lib/field-visits/routes.ts`) |
| **Personal info → Name** | Yes | **Yes** — Expo (notification text) | No | Required | App functionality; Account management | Sign-up `fullName`; `PUT /account`; a manager adding a person. Shared: push titles and bodies such as "From {name}", "{name} checked in outside the permitted area" pass through Expo (`apps/web/src/lib/notifications/index.ts`, `lib/push/sender.ts`) |
| **Personal info → Email address** | Yes | No | No | Required | App functionality; Account management | Sign-in/sign-up; `x-user-email` header (`lib/api.ts`); password reset to Supabase (`app/login.tsx`) |
| **Personal info → User IDs** | Yes | No | No | Required | App functionality; Account management | Account id in `x-user-id` and the bearer token on every call (`lib/api.ts`) |
| **Personal info → Address** | Yes (§6, item 6) | No | No | Optional | App functionality | Company address/city/pincode (`app/company-settings.tsx`); new company city/state; addresses on uploaded ID/address proof |
| **Personal info → Phone number** | Yes | No | No | Required (company sign-up `mobileNumber`) | App functionality; Account management | `lib/api-service.ts` sign-up, add person, `PUT /account` |
| **Personal info → Other info** | Yes | No | No | Optional | App functionality | Department, designation, role of people a manager adds; GSTIN; ID numbers and date of birth on uploaded identity documents (Aadhaar, PAN, passport presets, `app/documents.tsx`) |
| **Financial info → User payment info** | **Yes** (§6, item 5) | No | No | Optional | App functionality | Bank account details on a "Bank Cheque / Statement" uploaded to the document vault (`app/documents.tsx`). No bank/card fields, no payment flow in the app (`app/subscription.tsx` reads status only) |
| **Financial info → Other financial info** | **Yes** (§6, item 5) | No | No | Optional | App functionality | Balances and transactions on an uploaded bank statement. Salary and payslips are only displayed (`app/payroll.tsx`, `app/payslips.tsx`), not collected |
| **Health and fitness → Health info** | **Yes** (§6, item 5) | No | No | Optional | App functionality | Leave category "Sick Leave" and the free-text reason are sent with a leave request (`app/(tabs)/leave.tsx` `handleSubmit`). Blood group is not sent (`app/id-card.tsx` leaves it blank) |
| **Health and fitness → Fitness info** | Yes | No | No | **Optional** (separate "Physical activity" permission, only during consented route tracking) | App functionality | Steps, heading and activity (`modules/flowhrms-motion/.../MotionRecorder.kt`; `lib/motion.ts`), sent with route points |
| **Photos and videos → Photos** | Yes | No | No | Optional (a company can make a field-visit photo compulsory) | App functionality | Profile photo; task proof; field-visit "Reached" photo. All upload straight to Cloudinary |
| **Files and docs** | Yes | No | No | Optional | App functionality | Document vault — PDF or image (`app/documents.tsx`) |
| **App activity → App interactions** | **Yes** (Maps SDK, §6 item 1) | **Yes** — Google | No | Required (whenever a route map is shown) | Analytics | Maps SDK "map interaction events, such as panning and zooming" |
| **App activity → Other user-generated content** | Yes | **Yes** — Expo (notification text) | No | Optional | App functionality | Leave reason, task text and note, field-visit place/purpose/note, deletion reason. Shared: decision reasons and task titles appear in push text |
| **App activity → Other actions** | Yes | **Yes** — Expo (notification text) | No | Required | App functionality; Fraud prevention, security and compliance | Check-in/out events, leave and task decisions; audit trail (`audit_events`). Shared: "checked in outside the permitted area", "Leave approved: {dates}" in push text |
| **App info and performance → Crash logs** | **Yes** (Maps SDK, §6 item 1) | **Yes** — Google | No | Required (whenever a route map is shown) | Analytics | Maps SDK "stack traces during crashes within the SDK code". FlowHRMS has no crash-reporting SDK of its own |
| **App info and performance → Diagnostics** | Yes | **Yes** — Google (Maps SDK) | No | Required (sent automatically while those features are used) | App functionality; Analytics | Battery level with each route point; route signals PERMISSION_DENIED, BACKGROUND_DENIED, LOCATION_OFF, BATTERY_SAVER; upload outcome, HTTP status, error text, app version (`lib/cloudinary-service.ts` → `app/api/v1/cloudinary/report/route.ts`). Maps SDK request metadata |
| **Device or other IDs** | Yes | **Yes** — Expo (push token, installation ID); Google (Maps SDK identifier, IP) | No | **Required** (IP address on every request; the push token itself is optional) | App functionality; Fraud prevention, security and compliance | Expo push token → `POST /push/devices` (`lib/push.ts`), only after sign-in and with notifications allowed; `getExpoPushTokenAsync` sends the FCM token, an Expo installation ID and app/project id to `exp.host`. Firebase installation ID created only then (auto-init off). IP address and user agent stored with consent records (`apps/web/src/lib/consent/record.ts`, used by `app/api/v1/consent/route.ts` and `app/api/v1/auth/sign-up/route.ts`) and in hosting logs (§6, item 3). Maps SDK pseudonymous identifier and IP |
| Contacts, Messages, Audio, Calendar, Web browsing, Installed apps, Search history, In-app search, Purchase history, Credit info, Race/ethnicity, Political/religious beliefs, Sexual orientation, Videos, Music, Emails, SMS | **No** | | | | | No code path or permission for any of them |

## 4. Not data the app collects (but the page and privacy policy mention)

- **Salary, payslips, blood group** — received and displayed only.
- **Rate limiting** — keys are SHA-256 hashes of the IP or email (`apps/web/src/lib/security/rate-limiter.ts`); if `UPSTASH_REDIS_REST_URL` is set, only those hashes go to Upstash.
- **Password** — sent over HTTPS to FlowHRMS `/auth/sign-in`, handled by Supabase Auth; Play has no data type for credentials.
- **`x-user-email` / `x-user-id` / `x-tenant-id` headers** — go only to FlowHRMS's own API (declared as email / user IDs).
- **Sharing a report or payslip to another app** (`expo-sharing`) — user-initiated, falls under the user-initiated-action exception.
- **Activity Recognition (Google Play services)** — results are delivered on the device; the activity label is collected when the app sends it to FlowHRMS (declared as Fitness info).

## 5. Recipients: service provider or "shared"?

| Recipient | What it receives from the app's data | Role | Shared? |
|---|---|---|---|
| Supabase (DB, Auth, storage; Mumbai) | All records; email for sign-in and password reset | Processor for Flowacord | No — service provider |
| Cloudinary | Photos and documents uploaded from the app (private, signed delivery) | Storage for Flowacord | No — service provider |
| Hostinger | Every API request (IP in access logs); emails sent via SMTP | Hosting and email | No — service provider |
| Firebase Cloud Messaging (Google) | Firebase installation ID, FCM token, app version, Firebase user agent; notification payloads | Firebase privacy page: Google acts as "data processor… on their behalf" | No — service provider |
| **Expo push service** | FCM token, Expo installation ID, app/project id (from the phone); notification title and text (names, dates, reasons) from the server | Delivers notifications. Privacy policy says Expo collects end users' push tokens and uses data for its own analytics and research; no DPA on record | **Yes** (§6, item 2) — Name, Other UGC, Other actions, Device or other IDs |
| **Google Maps Platform — Maps SDK for Android** (in the app, when a map is shown) | IP address, request metadata, pseudonymous Maps SDK ID, SDK crash traces, map pan/zoom, the map area shown | Independent controller (Controller-Controller terms); collects "to maintain and improve Google services" | **Yes** (§6, item 1) — Device or other IDs, Diagnostics, Crash logs, App interactions |
| **Google Maps Platform — Routes API** (server) | Start/end coordinates of each field-visit leg (`apps/web/src/lib/field-visits/routes.ts`), no identifiers | Independent controller (same terms) | **Yes** — Precise and Approximate location |
| Google Play services Activity Recognition | Nothing leaves the phone because of it | On-device OS service | Not applicable |
| Google Drive | Encrypted backups (`apps/web/scripts/backup.ts`) | Storage for Flowacord | No — service provider |
| Upstash (if configured) | Hashed rate-limit keys only | Infrastructure for Flowacord | No — service provider; data is not identifying |
| Razorpay | Nothing from the app (website billing only) | — | Not applicable |
| MSG91 (SMS) | Nothing: built but not wired in | — | Not applicable |
| The customer company (employer) | Employees' records, shown to managers by role | The employer is the data fiduciary; Flowacord is its processor (Privacy Policy §1) | No (§6, item 7) |

## 6. Owner decisions — all Decided 6 Nov 2026

1. **Google Maps SDK in the app — Decided: declare it.**
   - Facts: a map is drawn only if the build has `GOOGLE_MAPS_ANDROID_API_KEY`. `eas.json` sets none (any profile); the local release build of 6 Nov 2026 has no `com.google.android.geo.API_KEY`; but the key can live in the EAS environment on expo.dev, which the repository can't show, and ROUTE-TRACKING.md §7 plans to add it.
   - Answer: declare what the Maps SDK collects as if the key ships — App interactions, Crash logs, Diagnostics, Device or other IDs — and declare them **shared with Google**, because Google Maps APIs are Controller Services (Google is not Flowacord's processor) and Google says it uses the data to improve its services. Purpose: Analytics. Also declared: Precise/Approximate location **shared** with Google for the server's Routes API calls (field-visit leg distance), on the same terms.
   - Reason: over-declaring is harmless if the key is absent; under-declaring is a violation the day it is added. The public page describes Google Maps under "Who receives it".
   - Owner: confirm on expo.dev → Project → Environment variables (production) whether `GOOGLE_MAPS_ANDROID_API_KEY` is set. If it is, nothing more to do. If it is not and never will be, the four Maps SDK answers may be removed (keep the Routes API location sharing while `GOOGLE_MAPS_SERVER_KEY` is set on the server).
2. **Expo's role — Decided: treat Expo as "shared".**
   - Facts: Expo's privacy policy says it may collect end users' push tokens and uses data for analytics, testing and research; it never calls itself a processor; no DPA is on record. The push FAQ says contents are held only in memory and queues.
   - Answer: **Shared = Yes** (purpose App functionality) for Device or other IDs (push token, installation ID) and for the notification text that passes through Expo: Name, Other user-generated content, Other actions. `ownPurposes: true` on Expo in `play-pages.ts`; the page lists Expo under "shared".
   - Owner must confirm: whether Flowacord has signed (or can sign) a DPA with Expo that makes it a processor. If yes, Expo can move back to the service-provider list and these four rows to "not shared" (Device or other IDs stays shared because of the Maps SDK). Alternative engineering fix: send pushes straight through FCM (`getDevicePushTokenAsync`), removing Expo from the data path.
3. **IP address — Decided: declare under Device or other IDs.**
   - Facts: stored with consent records and at sign-up (`lib/consent/record.ts`), and in Hostinger's access logs; never used to infer location.
   - Answer: Device or other IDs, collected, **required**, purpose Fraud prevention, security and compliance (plus App functionality for the push token). Shared only through the Maps SDK (Google). The public page's "Security data" row says IP is declared there.
   - Reason: Google says to disclose IP by its use; it identifies the device's connection and is used for security, so declaring it is the safe reading.
4. **Approximate location — Decided: declare it collected (optional, not ephemeral).**
   - Facts: `ACCESS_COARSE_LOCATION` is requested (it can't be dropped while `ACCESS_FINE_LOCATION` is requested on Android 12+). If the person grants only "Approximate": check-in sends the coarse fix, which the server refuses without storing; **field-visit taps send and store it** at any accuracy; route tracking records nothing.
   - Answer: Approximate location — collected, not ephemeral, optional, App functionality + Fraud prevention, security and compliance; shared with Google (Routes API) like precise location. The page has an "Approximate location" row.
5. **Financial info and Health info — Decided: declare both (optional).**
   - Facts: the app only displays salary, payslips and blood group — those are not collected. But the app does send (a) uploaded "Bank Cheque / Statement" documents, which carry bank account details and transactions, and (b) the "Sick Leave" category and a free-text reason with leave requests, which can describe symptoms.
   - Answer: Financial info → User payment info **and** Other financial info: collected, optional, App functionality, not shared. Health info: collected, optional, App functionality, not shared. Salary/payslips/blood group stay out (the page keeps its "shown but not sent" paragraph).
   - Reason: Google categorises by what the data is; a bank document and a sick-leave reason are financial and health information even inside a file or a text box. Over-declaring here is harmless.
6. **Company address and GSTIN — Decided: keep declared.**
   - Answer: Personal info → Address (optional) — company address, and addresses on uploaded ID/address proof; GSTIN under Personal info → Other info.
   - Reason: many companies on FlowHRMS are sole proprietors whose business address and GSTIN (which contains the PAN) identify a person.
7. **Employer as recipient — Decided: not "shared".**
   - Reason: Flowacord keeps the records for the employer (the data fiduciary; Flowacord is its processor), so the employer is the party the app serves, not an outside third party. Even read as a third party, the transfers fall under Google's exceptions: check-in, leave and task actions are user-initiated and expected to reach the employer, and route tracking goes to the employer only after the prominent disclosure and consent (`app/route-consent.tsx`). The public page now says plainly that the employer sees the records and that this is the purpose of the app; the route tracking section says the app is declared as an employee monitoring app.
   - Owner must confirm with the lawyer (no change needed unless the lawyer disagrees; then mark the location, personal info and app activity rows "shared", purpose App functionality).
8. **Firebase auto-start — Decided and fixed: auto-init off.**
   - Change: `apps/mobile/plugins/withoutFirebaseAutoInit.js` (in `app.json` plugins) adds `firebase_messaging_auto_init_enabled=false` and `firebase_analytics_collection_enabled=false` (Google's "Prevent auto initialization"; no Analytics SDK is present, the flag guards against adding one later).
   - Effect: no Firebase installation ID or FCM token is created or sent at app start. They are created when `lib/push.ts` calls `getExpoPushTokenAsync` — after sign-in, and only when notifications are allowed (Android 13+ asks; on older Android it is on unless the person turned notifications off). `FirebaseMessaging.getToken()` doesn't check the flag (verified in the `firebase-messaging-25.0.1` bytecode), and the app asks at every opening, so delivery and token refresh keep working.
   - Data safety effect: the push token becomes genuinely optional. Device or other IDs stays **Required** because of the IP address (item 3).
   - Verify on the release build: install, open, don't sign in → no FCM registration traffic; sign in, allow notifications → a test push arrives.
9. **Unused permissions — Decided and fixed: blocked.**
   - Facts: `USE_BIOMETRIC`/`USE_FINGERPRINT` come from expo-secure-store (`androidx.biometric`), used only with `requireAuthentication`, which the app never passes; `BIND_GET_INSTALL_REFERRER_SERVICE` comes from expo-application (`installreferrer:2.2`), used only by `getInstallReferrerAsync`, which nothing calls (app code or expo-notifications). No `expo-local-authentication`.
   - Change: added to `android.blockedPermissions` in `apps/mobile/app.json`; `npx expo config --type introspect` shows all three with `tools:node="remove"`. `./plugins/withoutTaskRestartOnBoot` stays the last plugin in `app.json` (`app.config.ts` still appends `react-native-maps` after it, as before).
10. **Shared "last updated" date — Decided: per-page dates.**
    - Change: `PAGE_LAST_UPDATED` and `lastUpdated(page)` in `play-pages.ts`; `LegalHero` takes an optional `page` prop. `/data-safety` passes it and shows **6 November 2026**; `/privacy-policy` and `/delete-account` keep `LAST_UPDATED` (5 November 2026), because today's changes don't alter their text (the `ownPurposes` flag is not rendered on `/privacy-policy`).
    - Note for the account-deletion work happening in parallel: if `/delete-account`'s wording changes, add `"/delete-account": "<date>"` to `PAGE_LAST_UPDATED` and pass `page="/delete-account"` to its `LegalHero`.

## 7. Where the published Privacy Policy (lib/consent/documents.ts, PRIVACY_V5) and /privacy-policy differ

Not edited here: changing notice text needs a new published version and the lawyer.

- It does not mention push notification tokens, Firebase installation IDs, or Expo/FCM as recipients of notification content.
- It does not say that Expo and Google Maps Platform may use data for their own purposes. The public `/privacy-policy` page (`app/(legal)/privacy-policy/page.tsx`) says service providers "do not receive it to use for their own purposes", which is not exact for Expo (decision 2) or Google Maps (decision 1, website Maps JavaScript API included). Its provider table is rendered from `SERVICE_PROVIDERS`; update the wording, then give `/privacy-policy` its own date in `PAGE_LAST_UPDATED`.
- It does not say FlowHRMS is declared to Google Play as an employee monitoring app.
- §2 "Everyone who signs in: IP address, device and browser details, and sign-in times" — broader than the app, no change needed.
- The public `/privacy-policy` page's §10 lists "receipts" among uploads; true on the website, not in the app.

## 8. Ready to paste — Play Console → Policy → App content → Data safety

Matches `/data-safety` as of 6 Nov 2026. Fill it in this order.

**Step 1 — Overview:** read, Next.

**Step 2 — Data collection and security:**
- Does your app collect or share any of the required user data types? **Yes**
- Is all of the user data collected by your app encrypted in transit? **Yes**
- Which of the following methods of account creation does your app support? **Username and password** (email + password). Delete account URL: `https://hrms.flowacord.com/delete-account`
- Do you provide a way for users to request that their data is deleted? **Yes**
- If the form also offers an optional URL for deleting some data *without* deleting the account: leave it empty. The app's data request deletes the account (`/delete-account`); there is no partial-deletion flow to point to.

**Step 3 — Data types** (tick exactly these):
- Location: **Approximate location**, **Precise location**
- Personal info: **Name**, **Email address**, **User IDs**, **Address**, **Phone number**, **Other info**
- Financial info: **User payment info**, **Other financial info**
- Health and fitness: **Health info**, **Fitness info**
- Photos and videos: **Photos**
- Files and docs: **Files and docs**
- App activity: **App interactions**, **Other user-generated content**, **Other actions**
- App info and performance: **Crash logs**, **Diagnostics**
- Device or other IDs: **Device or other IDs**
- Leave everything else unticked: Race and ethnicity, Political or religious beliefs, Sexual orientation, Purchase history, Credit score, Emails, SMS or MMS, Other in-app messages, Videos, Voice or sound recordings, Music files, Other audio files, Calendar events, Contacts, In-app search history, Installed apps, Web browsing history.

**Step 4 — Data usage and handling**, per type (Collected / Shared / Ephemeral / Required / Collection purposes / Sharing purposes):

| Data type | Collected | Shared | Processed ephemerally? | Required or optional | Collected — purposes | Shared — purposes |
|---|---|---|---|---|---|---|
| Approximate location | ✓ | ✓ | No | Optional | App functionality; Fraud prevention, security, and compliance | App functionality |
| Precise location | ✓ | ✓ | No | Required | App functionality; Fraud prevention, security, and compliance | App functionality |
| Name | ✓ | ✓ | No | Required | App functionality; Account management | App functionality |
| Email address | ✓ | – | No | Required | App functionality; Account management | – |
| User IDs | ✓ | – | No | Required | App functionality; Account management | – |
| Address | ✓ | – | No | Optional | App functionality | – |
| Phone number | ✓ | – | No | Required | App functionality; Account management | – |
| Other info | ✓ | – | No | Optional | App functionality | – |
| User payment info | ✓ | – | No | Optional | App functionality | – |
| Other financial info | ✓ | – | No | Optional | App functionality | – |
| Health info | ✓ | – | No | Optional | App functionality | – |
| Fitness info | ✓ | – | No | Optional | App functionality | – |
| Photos | ✓ | – | No | Optional | App functionality | – |
| Files and docs | ✓ | – | No | Optional | App functionality | – |
| App interactions | ✓ | ✓ | No | Required | Analytics | Analytics |
| Other user-generated content | ✓ | ✓ | No | Optional | App functionality | App functionality |
| Other actions | ✓ | ✓ | No | Required | App functionality; Fraud prevention, security, and compliance | App functionality |
| Crash logs | ✓ | ✓ | No | Required | Analytics | Analytics |
| Diagnostics | ✓ | ✓ | No | Required | App functionality; Analytics | Analytics |
| Device or other IDs | ✓ | ✓ | No | Required | App functionality; Fraud prevention, security, and compliance | App functionality; Analytics |

**Step 5 — Preview:** the listing should show "Data shared: Location, Personal info, App activity, App info and performance, Device or other IDs" and "Data collected" with all ten categories above; "Data is encrypted in transit"; "You can request that data be deleted". Save, then submit with the release.

**Privacy policy URL** (App content → Privacy policy): `https://hrms.flowacord.com/privacy-policy`.

## 9. Owner must do / confirm

- [ ] expo.dev → Project → Environment variables (production): is `GOOGLE_MAPS_ANDROID_API_KEY` set? (decision 1; never paste the value anywhere public)
- [ ] Expo DPA: signed or available? If signed, decision 2 can be relaxed (§6).
- [ ] Lawyer: confirm the employer-is-not-a-third-party reading (decision 7), and the Privacy Policy gaps in §7.
- [ ] Build a new AAB on EAS (the app.json changes only take effect in a new build), then in App bundle explorer check: no `USE_BIOMETRIC`, `USE_FINGERPRINT`, `BIND_GET_INSTALL_REFERRER_SERVICE`; meta-data `firebase_messaging_auto_init_enabled=false` and `isMonitoringTool=enterprise_management`.
- [ ] On that build: push still arrives after sign-in with notifications allowed (decision 8).
- [ ] Paste §8 into Play Console; deploy the website so `/data-safety` matches before the release goes live.
