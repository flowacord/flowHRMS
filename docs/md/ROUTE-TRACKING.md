# FlowHRMS — Route tracking (Field visits)

Version: 1.0 | Date: 2 November 2026 | Status: approved by the owner (2 Nov 2026), after reviewing a competitor demo. It reverses MODULES.md's exclusion of continuous location tracking for companies that switch it on (MODULES.md Amendment 5).

## 1. Why

Owners and managers want to see the whole working day of their field staff: where they went, how far they travelled, where they stopped and for how long. They also want to be sure the day they are shown is real. Taps alone (FIELD-VISITS-MODULE.md) say where someone *said* they were. A route shows where the phone actually was.

## 2. Invariants

1. **Working hours only.** Points are recorded from check-in to check-out, and only then. The server refuses any point outside an open working day, whatever the phone sends.
2. **Three switches, all needed:**
   - the company turns route tracking on in the field visit rules;
   - the company turns it on for the person;
   - the person agrees (employee notice v4, optional purpose `work_route`).
3. **Never blocking.** Someone who refuses, or whose phone can't share, still checks in and works. Their manager sees a red flag that says why, from when, and for how long. Nobody loses a day over a phone setting.
4. **Visible to the person.** Android shows a notification for as long as recording runs. The app shows "Route sharing on" on the home card. The person can see their own route, exactly as their manager sees it.
5. **Same audience as field visits.** A route is shown to:
   - the person themself;
   - their reporting manager;
   - the head of their department;
   - holders of `fieldvisits.view`.

   No new permission is added. Opening someone else's route is written to the audit log.
6. **Flags, not verdicts.** The server marks what doesn't add up: fake GPS, gaps, impossible jumps, visits tapped away from where the phone was. It never edits attendance because of a flag. People decide.
7. **Retention.** Raw points are deleted after **60 days**. The day's summary is kept: distance, moving, stopped and gap time, stops, and flags.

## 3. What the phone does

- **At check-in**, if the person is enrolled (the check-in reply and `GET /route/status` say so):
  1. The app shows the disclosure screen. It explains what is recorded and when, and that recording stops at check-out. Google Play requires this before the system prompt.
  2. It asks for location, then "Allow all the time".
  3. It records the `work_route` consent.
  4. It starts recording.
- **Recording** uses `expo-location` background updates with an Android foreground service and a visible notification:
  - a fix about every 60 s at high accuracy, even when standing still, so silence always means something stopped;
  - each fix carries time, coordinates, accuracy, speed, the mock-location flag and battery level.
- **Queue:** fixes go to a file queue. They are uploaded in batches of up to 200 when 10 are waiting or 3 minutes have passed, and again whenever the app opens. Offline fixes upload later with their own times, so no signal never shows as a gap.
- **Signals:** the phone reports when it knows why it can't record:
  - permission refused;
  - "all the time" refused;
  - location services off;
  - battery saver on;
  - consent missing;
  - recording started, stopped or resumed.
- **Stopping:** at check-out, or whenever the server replies `stop`, the app stops recording. The server replies `stop` when the day closed (including automatic check-out), tracking was switched off, or consent was withdrawn.
- **Self-healing:** each time the app opens during an open day, it checks that recording is running and restarts it if not.

## 4. What the server works out (`lib/route/analyse.ts`, pure)

- **Clean the points.**
  - Fake-GPS points are dropped and flagged.
  - Points worse than 150 m accuracy count as "alive" but are not used for distance.
  - A step faster than 250 km/h and longer than 2 km is an impossible jump, dropped and flagged.
- **Stops:** at least 5 minutes within 120 m. Each stop is named after the nearest company location or saved place inside that place's radius.
  - **Still so far.** The latest points can be a stop sooner: at least 3 points over 2 minutes, each within its own accuracy plus 25 m of their middle. A phone lying indoors wanders tens of metres while nobody moves, and that must never show as a walk.
- **Moves:** the stretch between stops, with distance summed from the points. It is called Walk below 7 km/h on average, and Travel above.
  - A step counts only when it is longer than the two points' accuracy added together. Each point's accuracy is taken as at most 50 m, or 20 m when the phone gave none. So wobbling in place adds nothing.
  - A stretch under 5 minutes is dropped as wobble if it covers under 50 m, or if it never leaves the wobble around its middle.
- **"Nothing received from the phone"** means no usable position at all. In the first minute, a single point shows on the map, not that message.
- **Gaps:** more than 10 minutes with no point while the day is open. This includes from check-in to the first point, and from the last point to check-out or now.
  - The reason is taken from the signals around the gap: location off, permission removed, battery saver, recording stopped, or not agreed.
  - Otherwise the reason is "Nothing received from the phone".
- **Visit checks.** For every Reached tap with a location:
  - if no point is within 3 minutes of the tap, the visit was tapped during a gap and is flagged;
  - if the nearest point at that time is more than 500 m away, the visit is flagged as tapped away from where the phone was.
- **Status for the team map:**
  - Moving or Stopped: the last point is under 10 minutes old.
  - Offline: the last point is older than that.
  - Not sharing: enrolled, but nothing received yet.
  - Checked out.
  - Not checked in.

## 5. Data (migration `20261102120000_route_tracking`)

| Table | Holds |
|---|---|
| `route_points` | One fix: time, coordinates, accuracy, speed, mock flag, battery. Unique on (`membershipId`, `at`), so a re-sent batch is harmless. |
| `route_signals` | What the phone reported, and when. |
| `route_days` | One row per attendance day: last position and battery, point count, and the analysed summary (distance, times, flag count, segments JSON). Updated on every upload; kept after the points are deleted. |
| `tenant_memberships.routeTracking` | The per-person switch. |

The field visit rules document gains `routeTracking: boolean`, off by default.

## 6. Screens

- **Web, Field visits → Routes:**
  - The team on a map, with everyone's last position coloured by status. On mobile widths the map sits above the list; at lg and wider they sit side by side. It refreshes every minute while the tab is visible.
  - "Who's tracked" lets `fieldvisits.view` holders switch people on and off.
- **Web, a person's day:** a Route card above the trips. It shows the route line, stops, visits, dashed red gaps, flags first, then the day as a timeline.
- **Web, My day:** the same card for the person themself.
- **App, Team routes** (managers): the same map and list. **Day route:** a map, flags, then the timeline. **Home:** a route status pill under the check-in card.
- **Settings → Field visits:** the company switch, with a plain-language note on what it means.

## 7. Before release

- Run the migration.
- Publish employee notice v4; everyone re-consents once.
- Add a "Maps SDK for Android" key, restricted to the app, as `GOOGLE_MAPS_ANDROID_API_KEY` on EAS.
- Build a new APK or AAB.
- Fill in the Play Console location permissions declaration, with a short video of the disclosure screen and the notification.
