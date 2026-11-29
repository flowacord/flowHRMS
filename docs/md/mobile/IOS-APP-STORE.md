# FlowHRMS on the App Store (iPhone)

The iPhone app is the same Expo app as Android (`apps/mobile`), built in the
cloud by EAS: no Mac needed. This replaces `IOS_RELEASE_PLAN.md`, which was
written for the abandoned Capacitor shell.

Decisions (owner, 27 Nov 2026):

- Published from the owner's **individual** Apple Developer account for now
  (the organisation conversion is pending with Apple). The App Store shows the
  account holder's legal name as the seller until the account becomes an
  organisation; the app can be moved then (App Store Connect → App transfer).
- **iPhone only** (`ios.supportsTablet: false`): no iPad screenshots or iPad
  review.
- **Google Maps only**, never Apple Maps, and on the iPhone from the first
  build (owner, 28 Nov 2026: "a very important part"). It needs the iOS key
  `GOOGLE_MAPS_IOS_API_KEY` in EAS environment variables (production and
  preview) — see "Google Maps key for iPhone" below. `ota-flags.json` says
  `iosMaps: true`, and `app.config.ts` stops any production iOS build that
  lacks the key, so no build ships that an update could break. Apple's App
  Privacy answers include what the Google Maps SDK collects.
- **Over-the-air updates** for everything that isn't native
  (`OTA-UPDATES.md`).
- **Store images are made-up screens with sample data**, never real
  screenshots (no personal data in listings).

## What the build already satisfies

| Apple requirement | How |
|---|---|
| Purpose strings for location, camera, photos, motion | `app.json` (`ios.infoPlist`, `expo-location` and `expo-image-picker` plugin options), specific to FlowHRMS |
| Background location only for a visible feature | Route tracking, only between check-in and check-out with consent; `showsBackgroundLocationIndicator: true` (the blue pill) |
| Export compliance | `ios.config.usesNonExemptEncryption: false` (HTTPS only) → no question at upload |
| Privacy manifest (required-reason APIs) | `ios.privacyManifests` in `app.json` |
| In-app account deletion (5.1.1(v)) | Account → Delete account (`app/delete-account.tsx`) |
| No in-app purchase needed (3.1.1) | The app sells nothing; no prices, buy button or payment link (`app/subscription.tsx`). Companies arrange plans with Flowacord outside the app (3.1.3(f), B2B). |
| Sign in with Apple (4.8) | Not required: no third-party or social sign-in |
| Support URL with contact details | `https://hrms.flowacord.com/support` |

## Building and sending to TestFlight (on any computer with the repo)

From `apps/mobile`, signed in to Expo with the account that owns the project:

```
npx eas-cli login
npm run build:ios
```

The first time, EAS asks you to sign in to Apple (your Apple ID, password
and two-factor code; typed by you) and offers to create the distribution
certificate, provisioning profile and push notification key. Say yes to all
three. Then:

```
npm run submit:ios
```

This uploads the newest build to App Store Connect, where it appears in
TestFlight after Apple's processing (10–30 minutes). Install TestFlight on
the iPhone to try it before submitting for review.

## App Store Connect — listing

| Field | Value |
|---|---|
| Name (30) | FlowHRMS (fallback if taken: "FlowHRMS by Flowacord") |
| Subtitle (30) | Attendance, leave & tasks |
| Bundle ID | com.flowhrms.app |
| SKU | flowhrms-ios |
| App Store Connect app ID | 6840091857 (in `eas.json` `submit.production.ios.ascAppId`) |
| Primary language | English (India) — or English (U.K.) if India isn't offered |
| Category | Business; secondary Productivity |
| Price | Free; no in-app purchases |
| Support URL | https://hrms.flowacord.com/support |
| Marketing URL | https://hrms.flowacord.com |
| Privacy Policy URL | https://hrms.flowacord.com/privacy-policy |
| Copyright | 2026 (the seller's name as shown by Apple) |
| Age rating | Answer "None"/"No" to every question → 4+ |
| Keywords (100) | `attendance,hrms,hr,payroll,leave,employee,staff,check in,field staff,timesheet,shift,payslip,tasks` |

**Promotional text (170):** Attendance with location check-in, leave in one
tap, tasks with photo proof and payslips on your phone. FlowHRMS keeps your
whole team in one simple app.

**Description:**

```
FlowHRMS runs your team's working day from one app: attendance with location check-in, leave, tasks with photo proof, and payslips. Built for Indian businesses.

FOR EMPLOYEES
• Check in and out in one tap. Your location is captured only at that moment, to confirm a permitted place of work
• Apply for leave and see your balance
• Get tasks, add a photo as proof and mark them done
• See your payslips and attendance history
• Your ID card, documents and profile in one place

FOR MANAGERS AND OWNERS
• See who is on duty right now
• Approve leave in one tap
• Assign tasks and review photo proof
• Employee directory with roles, departments and documents
• Daily reports, and an activity log of every change

ROUTE TRACKING, ONLY IF YOUR COMPANY USES IT AND YOU AGREE
If your company switches on route tracking and you agree, FlowHRMS records your route from check-in to check-out, even when the app is closed, so your field work is counted. Never before check-in or after check-out, and your iPhone shows when it is on. Continued use of location in the background can reduce battery life.

PRIVATE AND SECURE
• Encrypted in transit
• Each person sees only what their role allows
• Consent as required by India's Digital Personal Data Protection Act, 2023
• No ads

FlowHRMS is for companies that use FlowHRMS: your employer adds you, or a company owner can register their company in the app.

Help: help@flowacord.com
```

**Screenshots (6.9-inch, 1290 × 2796):** dashboard, My Punch, menu, team
tasks, employees, poster. Made-up company "Brightway Distributors" with
invented people. No mention of other platforms.

**App Preview video (optional):** 15–30 seconds, portrait 886 × 1920,
.mov/.mp4, recorded from the app with sample data only.

## App Review information

- Sign-in required: yes. Give the demo **Owner** and **Employee** logins
  (email + password) of a sample company with made-up data. Typed in App
  Store Connect only, never in this repository.
- Notes:

```
FlowHRMS is a workforce app for companies: attendance, leave, tasks and payslips. Employees are added by their employer; the demo accounts belong to a sample company with made-up data.

Location: captured when the person taps Check in / Check out, to confirm a permitted place of work. Background location is used only for route tracking, which a company switches on and each employee must agree to in the app; it runs only between check-in and check-out and the blue location indicator is shown. The demo company has route tracking off; the Employee account can check in from anywhere.

Camera and photos: task proof and expense receipts.
Notifications: leave and task updates.
Account deletion: Account > Delete account.

The app sells nothing. Companies arrange their FlowHRMS plan with Flowacord outside the app (business-to-business service, guideline 3.1.3(f)).
```

## App Privacy ("nutrition label")

Tracking: **No** (no data is used to track people across other companies'
apps or websites; no advertising). For every type below: **linked to the
user**, **not used for tracking**, purpose **App Functionality** (plus
"Fraud prevention / security" where noted — Apple lists that under App
Functionality).

| Apple category → type | Collected | Notes (same facts as `docs/md/PLAY-DATA-SAFETY.md`) |
|---|---|---|
| Contact Info → Name, Email Address, Phone Number, Physical Address | Yes | Account and company details; company address |
| Health & Fitness → Health | Yes | Sick-leave category and reason |
| Health & Fitness → Fitness | **No** on iPhone | The motion/step module is Android-only (`modules/flowhrms-motion`) |
| Financial Info → Payment Info / Other Financial Info | Yes | Only if someone uploads a bank cheque or statement to the document vault |
| Location → Precise Location, Coarse Location | Yes | Check-in/out; field visits; consented route tracking |
| User Content → Photos or Videos | Yes | Profile photo, task proof, field-visit photo |
| User Content → Other User Content | Yes | Leave reasons, task notes, documents |
| Identifiers → User ID | Yes | Account id |
| Identifiers → Device ID | Yes | Push notification token; Google Maps SDK. Purposes: App Functionality **and Analytics** |
| Diagnostics → Other Diagnostic Data | Yes | Battery level and tracking status sent with route points |
| Other Data → Other Data Types | Yes | Department, designation, ID details on uploaded documents; Google Maps SDK. Purposes: App Functionality **and Analytics** |
| Usage Data → Product Interaction | Yes, **not linked** | Google Maps SDK only. Purpose: Analytics |
| Diagnostics → Crash Data | Yes, **not linked** | Google Maps SDK only. Purpose: Analytics |
| Diagnostics → Performance Data | Yes, **not linked** | Google Maps SDK only. Purpose: Analytics |
| Contacts, Browsing, Search, Purchases, Sensitive Info, Audio, Fitness | No | — |

The Google Maps rows come from the SDK's own privacy manifest
(`GoogleMaps.bundle/PrivacyInfo.xcprivacy` in Google's
`GoogleMapsResources.zip`, version 11.4.0, read 28 Nov 2026): Crash Data,
Performance Data and Product Interaction not linked, Analytics; Device ID
linked, Analytics and App Functionality; Other Data Types linked, Analytics;
none used for tracking. Recheck it when react-native-maps or the Google
Maps SDK is upgraded.

## Google Maps key for iPhone

1. Google Cloud console → the project that already holds FlowHRMS's Maps
   keys → **APIs & Services → Library** → **Maps SDK for iOS** → **Enable**.
2. **APIs & Services → Credentials → Create credentials → API key**. Rename
   it "FlowHRMS iPhone maps".
3. **Application restrictions: iOS apps** → add bundle ID `com.flowhrms.app`.
4. **API restrictions: Restrict key** → tick only **Maps SDK for iOS** → Save.
5. expo.dev → the FlowHRMS project → **Environment variables** → Add:
   name `GOOGLE_MAPS_IOS_API_KEY`, the key as value, environments
   **production** and **preview**, visibility **Sensitive**.

Map loads from the mobile Maps SDKs are not billed by Google. The key never
goes in the repository (it is public).

## App Preview video (optional) and review video

App Preview (shown on the store page), per Apple's specifications:

- 15–30 seconds; .mov, .m4v or .mp4; up to 500 MB.
- 6.9-inch iPhone: **886 × 1920** portrait (or 1920 × 886 landscape).
- H.264 (or ProRes 422 HQ), up to 30 fps; stereo AAC audio track.
- Only footage of the app itself, recorded from the app: no hands, people,
  phone frames, other apps, or other platforms. Captions and simple
  transitions are fine. The first frame of the preview becomes its poster
  unless another is chosen.
- Recorded with the made-up sample company only — never real people's data.

A separate demo video for App Review (e.g. showing route tracking) goes in
App Review Information → Attachment; it is seen only by Apple and has no
size rules beyond a sensible length.
