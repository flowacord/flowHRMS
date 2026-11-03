# FlowHRMS — Push notifications

Version: 1.0 | Date: 3 November 2026 | Status: built; live once the steps in §6 are done.

## 1. What it does

Every notice FlowHRMS writes to the bell also goes to the person's phone, for anyone signed in to the Android app who allowed notifications:
- leave requests and decisions;
- tasks and proofs;
- attendance reviews;
- field visit taps and status updates;
- expense decisions;
- performance moments;
- a changed password.

Tapping a notification opens the matching screen in the app.

The path a notice takes:

```
notify() ──one transaction──► notifications + push_outbox (one row per phone)
                                   │
            after the response ────┤──── every minute, from cron
                                   ▼
                       lib/push/sender.ts ──► Expo push service ──► FCM ──► phone
                                   ▲                    │
                                   └──── receipts ◄─────┘
```

## 2. Phones (`push_devices`)

- After sign-in, and on each opening, the app does four things:
  1. It asks Android for permission. Android asks only once; after a refusal the app doesn't nag.
  2. It creates the "Notifications" channel.
  3. It gets the phone's Expo push token.
  4. It sends `POST /api/v1/push/devices`.
- One row per phone (unique token), for the person and company that are signed in.
  - If another person signs in on the phone, or the person switches company, the row moves to them.
  - Anything still waiting for the previous person is dropped. The sender also refuses to send a notice to a phone that now belongs to someone else.
- **Sign-out:**
  - The app calls `DELETE /api/v1/push/devices`, which can only remove the caller's own row.
  - The phone also stops accepting pushes itself (`unregisterForNotificationsAsync`). So even if the server can't be reached, a shared phone never buzzes for the last person.
- **When the app is gone:** if Expo says the app is no longer on a phone (`DeviceNotRegistered`), the phone is switched off (`disabledAt`). It is deleted after 30 days.

## 3. Queueing (`push_outbox`, `lib/push/outbox.ts`)

`notify()` writes the notice and its outbox rows in one transaction: both are saved, or neither is. A push is queued only when all of these hold:

1. **The phone:** the person has a phone registered in that company.
2. **The company's switch:** *Push notifications* is on in Module Management. It is on by default, and a person's feature exception applies too.
3. **The event's tick:** for notices that have a row in Settings → Notifications, the company hasn't unticked Push for that event. Push is ticked until the company unticks it.
4. **Quiet hours:** a push written during quiet hours waits until they end. The default is 9 pm to 7 am, in the company's time zone. In-app notices are not held. A changed password is urgent and is never held.

## 4. Sending (`lib/push/sender.ts`)

- **Claiming:** a sender claims due rows with `UPDATE … FOR UPDATE SKIP LOCKED`, moving their next try 3 minutes out. Two senders never send the same row. If a sender crashes, its rows are claimed again 3 minutes later.
- **Batches:** up to 100 messages per request to `https://exp.host/--/api/v2/push/send`.
- **Expo's tickets:**

  | Ticket | What happens |
  |---|---|
  | ok | `SENT`, ticket kept |
  | `DeviceNotRegistered` | `FAILED`, phone switched off |
  | `MessageTooBig` | `FAILED` |
  | anything else, or no answer | tried again after 1, 5, 15 and 60 minutes, then 4 hours; `FAILED` after the fifth try |

  "Anything else" includes a rate limit, FCM trouble, and FCM credentials not uploaded yet.
- **Too old:** a notice more than 24 hours old is not pushed. It is still in the bell.
- **Receipts:** 15 minutes after sending, the sender asks Expo whether FCM took each message. A receipt saying the app is gone switches the phone off. Any other error is kept on the row.
- **Tidying:** sent and failed rows are deleted after 30 days.
- **When it runs:**
  - straight after the request that queued something, using Next's `after()`, so phones buzz within seconds;
  - every minute from cron, `POST /api/push/send`, for retries, pushes released when quiet hours end, receipts and tidying.
  - Without cron, pushes still go out straight away; held and retried ones wait for the next request that queues something.

## 5. Settings

- **Module Management → Notifications → Push notifications:** the company's switch.
- **Settings → Notifications:** a per-event Push tick, and quiet hours.
- **On the phone:** Android's own notification permission for FlowHRMS.

## 6. Turning it on (owner's steps)

1. **Firebase config for builds.** Done 3 Nov 2026: the EAS file variable `GOOGLE_SERVICES_JSON`, read by `apps/mobile/app.config.ts`. `google-services.json` is never committed.
2. **Upload the FCM V1 service-account key to EAS.** In `apps/mobile`, run `npx eas-cli credentials` → Android → preview (and production) → Google Service Account → FCM V1. The key comes from Firebase console → Project settings → Service accounts → Generate new private key. Keep the downloaded file out of the repository and delete it after uploading.
3. **Set the cron secret on the server.** In Hostinger, set the environment variable `PUSH_CRON_SECRET` to 64 random hex characters, then redeploy.
4. **Add the cron job.** In Hostinger hPanel → Advanced → Cron Jobs, every minute:
   `curl -s -X POST -H "Authorization: Bearer <PUSH_CRON_SECRET>" https://hrms.flowacord.com/api/push/send > /dev/null`
   If the plan has no cron, use any scheduler that can send that request, such as cron-job.org.
5. **Build a new APK** (`npm run build:apk`), install it, and allow notifications when asked.
6. **Optional:** if "Enhanced security for push notifications" is switched on for the Expo project, set `EXPO_ACCESS_TOKEN` on the server too.

## 7. Checking it

- **Live data:** `push_devices` shows whose phones are registered. `push_outbox` shows each message's status, tries, error and Expo ticket.
- **The cron route** answers with counts only, for example `{ ok, send: { claimed, sent, retrying, failed }, receipts, pruned }`. It never returns a token, a title or a name.
