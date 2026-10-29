# Google Play readiness: legal pages, account deletion, Data safety

Updated 28 Oct 2026, branch `play/legal-and-deletion`. Nothing here is
deployed. These are code-level findings, not legal advice, and they do not
guarantee Play approval. Play Console declarations are completed by the
owner in Play Console; publishing a web page does not complete any of them.

## Official sources (checked 28 Oct 2026)

| Topic | Source |
|---|---|
| User Data policy (privacy policy, prominent disclosure, account deletion) | https://support.google.com/googleplay/android-developer/answer/10144311 |
| Account deletion requirements | https://support.google.com/googleplay/android-developer/answer/13327111 |
| Data safety form | https://support.google.com/googleplay/android-developer/answer/10787469 |
| Payments (Play billing) | https://support.google.com/googleplay/android-developer/answer/9858738 |
| Location permissions | https://support.google.com/googleplay/android-developer/answer/9799150 |
| Photo and video permissions | https://support.google.com/googleplay/android-developer/answer/14115180 |
| Target API level | https://support.google.com/googleplay/android-developer/answer/11926878 |
| App access (review sign-in details) | https://support.google.com/googleplay/android-developer/answer/15748846 |
| Financial features declaration | https://support.google.com/googleplay/android-developer/answer/13849271 |

What these say, in short:

- **Privacy policy:** a link in Play Console *and* a link or text inside the app; a public, non-geofenced web page, not a PDF; it must name the developer, give a privacy contact, describe the data collected and shared, secure handling, and retention and deletion.
- **Account deletion** applies because the app lets people create an account (company sign-up on the login screen). Required: an option inside the app that is "readily discoverable", *and* a web resource whose link goes in Play Console. The web page must name the app or developer, make the request route prominent, and say what is deleted and kept. An email address or a form is an accepted way to ask. Deactivating or freezing an account does not count as deleting it. Requests must be completed "within a reasonably quick period of time"; no fixed deadline is given.
- **Data safety:** declare data the app sends off the device, including data handled by SDKs. Data processed by service providers on your behalf is not "sharing".
- **Payments:** in-app purchases of subscriptions or app features must use Play billing, unless you enrol in an alternative-billing programme for an eligible country. The app may not lead users to another way to pay.

## Checklist

| Requirement | Now | Missing | Owner action |
|---|---|---|---|
| Privacy policy URL in Play Console | `/privacy-policy` built and public (after deploy) | Deploy | Enter `https://hrms.flowacord.com/privacy-policy` |
| Privacy policy inside the app | **Done:** login footer, Account → Privacy Policy | — | — |
| In-app account deletion | **Done:** Menu → Delete Account, and Account → Delete account. It sends a real request (`POST /api/v1/data-requests`) | New app build | Ship the build |
| Web deletion resource | **Done:** `/delete-account` names FlowHRMS and Flowacord, gives three routes (app, website, email), what is deleted and kept, and the timing | Deploy | Enter `https://hrms.flowacord.com/delete-account` in the Data safety form |
| Deletion actually carried out | **Done:** documented manual process (`docs/md/ACCOUNT-DELETION-RUNBOOK.md`) | No automation; company closure blocked (audit logs) | Follow the runbook for each request; decide the audit-log question |
| Data safety form | Answers below | — | Complete in Play Console |
| Background location | Not requested (checked in the generated config) | — | Confirm in the built AAB |
| Prominent disclosure before the location prompt | Consent screen covers location; the system prompt appears when you tap Check in | No separate screen just before the Android prompt | Recommended: one short explanation screen before the first location request |
| Photo permissions | System pickers only; no READ_MEDIA_* | — | — |
| Unused permissions | **Done:** microphone blocked, notifications package removed | `SYSTEM_ALERT_WINDOW` (Expo template default) | Optional: add it to `android.blockedPermissions` |
| **Payments** | The Subscription screen's **Pay Now** says "Payment Successful… subscription is active" but charges and activates nothing (`/api/v1/billing` POST only invents an order id); its proforma invoice is hard-coded | **Blocker** | Remove or hide in-app purchase for the Play build, or implement Play billing / an approved alternative-billing programme |
| Target API level | Not checked in this task | — | Make sure the build targets the API level Play currently requires |
| App access for review | — | Demo login | Give reusable demo credentials for a test company with no workplace-area restriction |
| Financial features declaration | — | Console | The app shows payslips and does no lending, payments or trading; likely "no financial features". Confirm |

## Data safety answers (from verified app behaviour)

Collected means sent from the app to FlowHRMS. No data is **shared**: every
third party in use (Supabase, Cloudinary, Hostinger, Google, Razorpay)
processes data on Flowacord's behalf. Data is **encrypted in transit**: the
app's API is `https://hrms.flowacord.com`, and uploads go to Cloudinary
over HTTPS. Users **can request deletion**: in the app, on the website, or
by email.

| Play data type | Collected | Required or optional | Purposes | Evidence |
|---|---|---|---|---|
| Personal info → Name | Yes | Required | App functionality, Account management | sign-up, profile |
| Personal info → Email address | Yes | Required | Account management, App functionality; Developer communications (owners' optional product updates) | sign-in, sign-up |
| Personal info → Phone number | Yes | Required for company sign-up; set by the admin for employees | Account management, App functionality | sign-up `mobileNumber` |
| Personal info → User IDs | Yes | Required | Account management | account id, employee code |
| Personal info → Other info | Yes | Required | App functionality | designation, department, joining date |
| Location → Precise location | Yes | Required to check in from the app | App functionality, Fraud prevention / security | `POST /attendance/punch` lat/lng/accuracy |
| Location → Approximate location | Declared permission (ACCESS_COARSE_LOCATION); the app requests precise | Required | App functionality | app.json |
| Financial info → Other financial info | Yes (salary details entered by admins; payslips) | Required for payroll features | App functionality | payroll screens |
| Health and fitness → Health info | Yes (blood group, optional) | Optional | App functionality (ID card) | account / ID card |
| Photos and videos → Photos | Yes | Optional | App functionality | task proof, profile photo |
| Files and docs | Yes | Optional | App functionality | document vault, receipts |
| App activity → Other user-generated content | Yes (leave reasons, task notes) | Optional | App functionality | leave, tasks |
| App activity → Other actions | Yes (the activity log of changes) | Required | Fraud prevention / security / compliance | audit events |
| Device or other IDs | Not collected by the app. The server records IP address and user agent with consent | — | Judgment call; IP is not a category of its own in Play's guidance | consent records |
| Crash logs, Diagnostics | No | — | — | no crash or analytics SDK |
| Contacts, Messages, Calendar, Audio, Web history, Installed apps | No | — | — | — |

Account creation questions: the app allows account creation (company
sign-up) and sign-in with email and password; the deletion URL is
`https://hrms.flowacord.com/delete-account`.

## Permissions the build will request

Taken from `expo config --type introspect` and the installed native
modules' manifests. Confirm against the built AAB with
`aapt dump permissions`.

- **Location:** `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` (foreground only).
- **Camera:** `CAMERA` (task-proof photos).
- **Storage:** `READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE`, Android 12 and older only (`maxSdkVersion 32` added by the image-picker plugin). `app.json` also lists `READ_EXTERNAL_STORAGE` without a cap; it grants nothing on Android 13+.
- **Network:** `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE` (expo-network, installed but unused).
- **Template defaults:** `VIBRATE`, `SYSTEM_ALERT_WINDOW` (Expo template).
- **Removed:** `RECORD_AUDIO` (`microphonePermission: false` adds `tools:node="remove"`), and `POST_NOTIFICATIONS` / `RECEIVE_BOOT_COMPLETED` / Firebase messaging (expo-notifications uninstalled).

## Remaining decisions and missing facts

1. **Postal address:** not in any record. Send it to publish (`POSTAL_ADDRESS` in `lib/legal/play-pages.ts`).
2. **Lawyer:** confirm the approval covers `/privacy-policy`, `/delete-account` and `/data-safety`. `/privacy` is unchanged.
3. **Payments blocker:** see the checklist.
4. **Company closure:** `purgeTenant` deletes audit events. Decide how they are kept for a year.
5. **Backups:** prune once and empty the Google Drive Bin before go-live; then weekly.
6. **Production email settings:** Hostinger SMTP, sending as help@flowacord.com, was verified locally. Confirm the Hostinger environment matches.
7. **Other providers' regions** (Cloudinary, Hostinger, Google, Razorpay) are unverified; the pages say they may process data outside India.
8. **Bank details:** confirm uploaded documents are the only way they enter FlowHRMS.
9. **LAST_UPDATED:** set to the deployment date in the publishing change.
10. **No HSTS header** on the live site. HTTP is redirected to HTTPS; adding HSTS at Hostinger is recommended.
