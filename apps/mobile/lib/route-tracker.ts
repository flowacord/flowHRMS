import { Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as Battery from 'expo-battery';
import * as FileSystem from 'expo-file-system/legacy';
import * as Notifications from 'expo-notifications';
import { apiClient, hasSession } from './api';
import {
  activitiesAt,
  drainSteps,
  motionPermissionMissing,
  requestMotionPermission,
  startMotion,
  stopMotion,
  type Activity,
} from './motion';

/**
 * Route tracking on the phone (ROUTE-TRACKING.md §3).
 *
 * From check-in to check-out, for people whose company switched it on and
 * who agreed, Android takes a satellite fix every few seconds through a
 * foreground service — with its notification showing the whole time — and
 * this file keeps the ones that add something and sends them in batches.
 *
 * Why every 2 s: a fix a minute is too sparse for the GPS to stay locked,
 * so Android answers from mobile towers and Wi-Fi instead, and fixes a
 * minute apart joined by straight lines cut across buildings. Navigation
 * and fitness apps sample every 1–2 s for the same reason. In the
 * background Android hands them over once a minute, so the app wakes no
 * more often than before.
 *
 * Alongside, when the person allows "Physical activity" (./motion.ts):
 * steps with the way the phone faced, so the server can follow a walk
 * through a short stretch without GPS, and what they were doing (still,
 * walking, in a vehicle), attached to each fix. The server decides
 * whether to keep going: it answers "stop" once the day has closed (by
 * check-out or automatically), tracking was switched off, or consent was
 * withdrawn. Fixes taken offline are sent later with their own times.
 *
 * The task must be defined when the JS bundle loads, before any screen:
 * Android may start the app headless just to deliver locations. Importing
 * this file from app/_layout.tsx does that.
 */

export const ROUTE_TASK = 'flowhrms-route';
const QUEUE_FILE = `${FileSystem.documentDirectory ?? ''}route-queue.json`;
/** Send when this many fixes wait, or this long after the last send. */
const BATCH_POINTS = 60;
const BATCH_EVERY_MS = 3 * 60_000;
/** Never keep more than this many unsent (a long day on the move, offline). */
const QUEUE_MAX = 20_000;
const SEND_MAX = 450;
const STEPS_MAX = 20_000;
const SEND_STEPS_MAX = 900;
/** How often the GPS is asked for a fix, and how often the background hears. */
const FIX_EVERY_MS = 2_000;
const DELIVER_EVERY_MS = 60_000;
/**
 * Which fixes to keep. Moving: every one. Standing still: one a minute, so
 * silence still means something stopped. Never one that is only a
 * tower or Wi-Fi guess (worse than GOOD_FIX_M), except as that minute's
 * sign of life.
 */
const KEEP_EVERY_MS = 55_000;
const GOOD_FIX_M = 40;
const MOVING_MPS = 0.5;
/**
 * Bumped whenever the recording options change. Android keeps a running
 * task's old options across app updates, so a phone recording with an
 * older version is restarted with the new ones the next time the app opens.
 */
const OPTIONS_VERSION = 3;

export type SignalKind =
  | 'STARTED'
  | 'STOPPED'
  | 'RESUMED'
  | 'PERMISSION_DENIED'
  | 'BACKGROUND_DENIED'
  | 'LOCATION_OFF'
  | 'BATTERY_SAVER'
  | 'CONSENT_MISSING';

interface QueuedPoint {
  at: string;
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  isMocked: boolean;
  batteryPct: number | null;
  activity: Activity | null;
}

interface QueuedStep {
  at: string;
  steps: number;
  headingDeg: number | null;
}

interface QueuedSignal {
  at: string;
  kind: SignalKind;
  detail: string | null;
}

interface Queue {
  points: QueuedPoint[];
  steps: QueuedStep[];
  signals: QueuedSignal[];
  lastSentAt: number;
  /** Asked for "Physical activity" already (Android shows it once anyway). */
  motionAsked: boolean;
  /** OPTIONS_VERSION of the recording now running. */
  optionsVersion: number;
  /** The last fix kept, sent or not, to judge the next one against. */
  lastKept: { at: number; lat: number; lng: number } | null;
  /** The last signal of each kind, so one cause is reported once, not every minute. */
  lastSignal: Partial<Record<SignalKind, number>>;
}

export interface RouteStatus {
  companyOn: boolean;
  enrolled: boolean;
  consented: boolean;
  dayOpen: boolean;
  checkInAt: string | null;
  /** Record now? */
  record: boolean;
  stopReason: 'company_off' | 'not_enrolled' | 'no_consent' | 'checked_out' | null;
  /**
   * After the company's automatic check-out, while the day can still get
   * overtime: keep a recording already running going until this time
   * (overtime spec §6.9); `record` is false then, for older builds. The
   * server answers "stop" when it ends. Null otherwise; absent from older
   * servers.
   */
  watch?: { until: string } | null;
  canViewTeam: boolean;
  retentionDays: number;
}

// ---------------------------------------------------------------- queue

let lock: Promise<unknown> = Promise.resolve();
/** One reader-writer at a time: the task and the screens share the file. */
function withQueue<T>(fn: (q: Queue) => Promise<T> | T): Promise<T> {
  const run = lock.then(async () => {
    const q = await readQueue();
    const result = await fn(q);
    await writeQueue(q);
    return result;
  });
  lock = run.catch(() => undefined);
  return run;
}

async function readQueue(): Promise<Queue> {
  const empty: Queue = {
    points: [],
    steps: [],
    signals: [],
    lastSentAt: 0,
    motionAsked: false,
    optionsVersion: 0,
    lastKept: null,
    lastSignal: {},
  };
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return empty;
  try {
    const info = await FileSystem.getInfoAsync(QUEUE_FILE);
    if (!info.exists) return empty;
    const parsed = JSON.parse(await FileSystem.readAsStringAsync(QUEUE_FILE)) as Partial<Queue>;
    return {
      points: Array.isArray(parsed.points) ? parsed.points : [],
      steps: Array.isArray(parsed.steps) ? parsed.steps : [],
      signals: Array.isArray(parsed.signals) ? parsed.signals : [],
      lastSentAt: typeof parsed.lastSentAt === 'number' ? parsed.lastSentAt : 0,
      motionAsked: parsed.motionAsked === true,
      optionsVersion: typeof parsed.optionsVersion === 'number' ? parsed.optionsVersion : 0,
      lastKept: parsed.lastKept && typeof parsed.lastKept.at === 'number' ? parsed.lastKept : null,
      lastSignal: parsed.lastSignal && typeof parsed.lastSignal === 'object' ? parsed.lastSignal : {},
    };
  } catch {
    return empty;
  }
}

/**
 * Forget everything queued. On sign-out, so nothing one person recorded is
 * ever sent later under whoever signs in next on this phone. In the queue's
 * own turn, so a write already under way can't bring it back.
 */
function clearQueue(): Promise<void> {
  const run = lock.then(async () => {
    if (Platform.OS === 'web' || !FileSystem.documentDirectory) return;
    try {
      await FileSystem.deleteAsync(QUEUE_FILE, { idempotent: true });
    } catch {}
  });
  lock = run.catch(() => undefined);
  return run;
}

async function writeQueue(q: Queue): Promise<void> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return;
  if (q.points.length > QUEUE_MAX) q.points = q.points.slice(-QUEUE_MAX);
  if (q.steps.length > STEPS_MAX) q.steps = q.steps.slice(-STEPS_MAX);
  try {
    await FileSystem.writeAsStringAsync(QUEUE_FILE, JSON.stringify(q));
  } catch {
    // A full disk loses fixes, which shows as a gap — never a crash.
  }
}

/** Note something the manager should know, at most once an hour per kind. */
export function reportSignal(kind: SignalKind, detail: string | null = null, everyMs = 60 * 60_000) {
  return withQueue((q) => {
    const now = Date.now();
    if (now - (q.lastSignal[kind] ?? 0) < everyMs) return;
    q.lastSignal[kind] = now;
    q.signals.push({ at: new Date(now).toISOString(), kind, detail });
  });
}

async function batteryPct(): Promise<number | null> {
  try {
    const level = await Battery.getBatteryLevelAsync();
    return level >= 0 ? Math.round(level * 100) : null;
  } catch {
    return null;
  }
}

function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Worth keeping? See KEEP_EVERY_MS. */
function worthKeeping(loc: Location.LocationObject, last: Queue['lastKept']): boolean {
  if (!last || loc.timestamp - last.at >= KEEP_EVERY_MS) return true;
  if (loc.timestamp <= last.at) return false;
  const accuracy = loc.coords.accuracy ?? GOOD_FIX_M;
  if (accuracy > GOOD_FIX_M) return false;
  const moving = (loc.coords.speed ?? 0) >= MOVING_MPS;
  const metres = metresBetween(last, { lat: loc.coords.latitude, lng: loc.coords.longitude });
  return moving ? metres >= 2 : metres >= Math.max(10, accuracy);
}

// ---------------------------------------------------------------- sending

let sending = false;

/**
 * Send what's waiting. Returns the server's word on whether to keep
 * recording, or null when nothing was sent (offline, nothing queued).
 */
export async function flushRoute(force = false): Promise<'continue' | 'stop' | null> {
  if (sending || Platform.OS === 'web') return null;
  sending = true;
  try {
    const batch = await withQueue((q) => {
      const due = force || q.points.length >= BATCH_POINTS || Date.now() - q.lastSentAt >= BATCH_EVERY_MS;
      if (!due || (q.points.length === 0 && q.steps.length === 0 && q.signals.length === 0)) return null;
      return {
        points: q.points.slice(0, SEND_MAX),
        steps: q.steps.slice(0, SEND_STEPS_MAX),
        signals: q.signals.slice(0, 50),
      };
    });
    if (!batch) return null;

    const res = await apiClient<{ ok: boolean; data?: { tracking: 'continue' | 'stop' } }>('/route/points', {
      method: 'POST',
      body: JSON.stringify(batch),
    });
    // Anything but a rejected batch keeps the fixes for the next try.
    const rejected = res.status === 400;
    if (!res.data?.ok && !rejected) return null;

    await withQueue((q) => {
      const sentPoints = new Set(batch.points.map((p) => p.at));
      const sentSteps = new Set(batch.steps.map((p) => p.at));
      const sentSignals = new Set(batch.signals.map((s) => `${s.at}|${s.kind}`));
      q.points = q.points.filter((p) => !sentPoints.has(p.at));
      q.steps = q.steps.filter((p) => !sentSteps.has(p.at));
      q.signals = q.signals.filter((s) => !sentSignals.has(`${s.at}|${s.kind}`));
      q.lastSentAt = Date.now();
    });
    const tracking = res.data?.data?.tracking ?? null;
    if (tracking === 'stop') await stopRecording();
    return tracking;
  } finally {
    sending = false;
  }
}

// ---------------------------------------------------------------- the task

TaskManager.defineTask(ROUTE_TASK, async ({ data, error }) => {
  if (error) {
    await reportSignal('PERMISSION_DENIED', error.message?.slice(0, 200) ?? null);
    await flushRoute(true);
    return;
  }
  const locations = (data as { locations?: Location.LocationObject[] } | undefined)?.locations ?? [];
  if (locations.length === 0) return;
  // Nobody signed in (signed out, or the session ended while the app was
  // closed): stop, and keep nothing — never a fix recorded for no one.
  if (!(await hasSession())) {
    await stopRecording();
    await clearQueue();
    return;
  }
  // Android 13+ with notifications refused: the service's notification is
  // hidden, so the person can't see that their route is recorded. Stop,
  // and keep nothing from this batch (D5).
  if (!(await notificationsAllowed())) {
    await stopRecording();
    await reportSignal(...signalFor('notifications'), 0);
    await flushRoute(true);
    return;
  }
  // Android may have restarted the app just to deliver these: start the
  // step counter and activity again (it does nothing when already running).
  startMotion();
  const battery = await batteryPct();
  const sorted = [...locations].sort((a, b) => a.timestamp - b.timestamp);
  const doing = activitiesAt(sorted.map((loc) => loc.timestamp));
  const steps = drainSteps();
  await withQueue((q) => {
    for (const s of steps) {
      q.steps.push({ at: new Date(s.at).toISOString(), steps: s.steps, headingDeg: s.headingDeg });
    }
    sorted.forEach((loc, k) => {
      if (!worthKeeping(loc, q.lastKept)) return;
      q.lastKept = { at: loc.timestamp, lat: loc.coords.latitude, lng: loc.coords.longitude };
      q.points.push({
        at: new Date(loc.timestamp).toISOString(),
        lat: loc.coords.latitude,
        lng: loc.coords.longitude,
        accuracyM: loc.coords.accuracy ?? null,
        speedMps: loc.coords.speed !== null && loc.coords.speed >= 0 ? loc.coords.speed : null,
        isMocked: Boolean((loc as { mocked?: boolean }).mocked),
        batteryPct: battery,
        activity: doing[k],
      });
    });
  });
  try {
    if (await Battery.isLowPowerModeEnabledAsync()) await reportSignal('BATTERY_SAVER', null, 3 * 60 * 60_000);
  } catch {}
  await flushRoute();
});

// ---------------------------------------------------------------- start / stop

export async function isRecording(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    return await Location.hasStartedLocationUpdatesAsync(ROUTE_TASK);
  } catch {
    return false;
  }
}

async function stopRecording(): Promise<void> {
  stopMotion();
  if (await isRecording()) {
    try {
      await Location.stopLocationUpdatesAsync(ROUTE_TASK);
    } catch {}
  }
}

/**
 * What's missing before recording can run:
 * - `services`: the phone's location is off;
 * - `foreground`: no location permission;
 * - `precise`: only Approximate location (Android 12+ / iOS 14+). A route
 *   from approximate fixes is useless, so it never records on one (D8);
 * - `background`: no "Allow all the time";
 * - `notifications`: Android 13+ with notifications refused. The recording
 *   notification would be hidden, so it never records then (D5).
 */
export type PermissionState = 'ready' | 'foreground' | 'precise' | 'background' | 'services' | 'notifications';

/**
 * Details sent with PERMISSION_DENIED, so the cause can be told apart. The
 * kinds are a database enum on the server: the existing one is reused.
 */
const APPROXIMATE_ONLY = 'approximate_only';
const NOTIFICATIONS_OFF = 'notifications_off';

/** The signal each missing piece is reported as. */
function signalFor(need: Exclude<PermissionState, 'ready'>): [SignalKind, string | null] {
  switch (need) {
    case 'services':
      return ['LOCATION_OFF', null];
    case 'background':
      return ['BACKGROUND_DENIED', null];
    case 'precise':
      return ['PERMISSION_DENIED', APPROXIMATE_ONLY];
    case 'notifications':
      return ['PERMISSION_DENIED', NOTIFICATIONS_OFF];
    default:
      return ['PERMISSION_DENIED', null];
  }
}

/** Precise location, not only Approximate. Systems with no such choice count as precise. */
function isPrecise(fg: Location.LocationPermissionResponse): boolean {
  if (Platform.OS === 'android') return fg.android ? fg.android.accuracy === 'fine' : true;
  if (Platform.OS === 'ios') return fg.ios ? fg.ios.accuracy !== 'reduced' : true;
  return true;
}

/**
 * From Android 13 (API 33) notifications need the person's permission.
 * Without it, a foreground service's notification shows only in the Task
 * Manager, not in the notification shade.
 */
function notificationsMatter(): boolean {
  return Platform.OS === 'android' && Number(Platform.Version) >= 33;
}

/**
 * Whether the recording notification can be seen. A failed check counts as
 * no: route sharing never records where the person might not see it.
 */
export async function notificationsAllowed(): Promise<boolean> {
  if (!notificationsMatter()) return true;
  try {
    return (await Notifications.getPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/**
 * Ask for notifications if Android still offers the prompt; true when
 * they're allowed. Push registration asks too (./push.ts), but it may have
 * been refused, or skipped on a build without push.
 */
export async function requestNotificationPermission(): Promise<boolean> {
  if (!notificationsMatter()) return true;
  try {
    let permission = await Notifications.getPermissionsAsync();
    if (permission.granted) return true;
    if (!permission.canAskAgain) return false;
    // Android 13 shows the prompt only once the app has a channel: the same
    // channel, with the same settings, as push registration (./push.ts).
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Notifications',
      importance: Notifications.AndroidImportance.HIGH,
    });
    permission = await Notifications.requestPermissionsAsync();
    return permission.granted;
  } catch {
    return false;
  }
}

/** What's missing before recording can run, without asking for anything. */
export async function permissionState(): Promise<PermissionState> {
  if (!(await Location.hasServicesEnabledAsync().catch(() => true))) return 'services';
  const fg = await Location.getForegroundPermissionsAsync();
  if (fg.status !== 'granted') return 'foreground';
  if (!isPrecise(fg)) return 'precise';
  const bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== 'granted') return 'background';
  if (!(await notificationsAllowed())) return 'notifications';
  return 'ready';
}

/**
 * Ask for what's missing. Android shows "Allow all the time" in system
 * settings. Location comes first, straight after the disclosure; then
 * notifications, which the disclosure also explains.
 */
export async function requestPermissions(): Promise<PermissionState> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') {
    await reportSignal('PERMISSION_DENIED', null, 0);
    return 'foreground';
  }
  if (!isPrecise(fg)) {
    await reportSignal(...signalFor('precise'), 0);
    return 'precise';
  }
  const bg = await Location.requestBackgroundPermissionsAsync();
  if (bg.status !== 'granted') {
    await reportSignal('BACKGROUND_DENIED', null, 0);
    return 'background';
  }
  if (!(await Location.hasServicesEnabledAsync().catch(() => true))) {
    await reportSignal('LOCATION_OFF', null, 0);
    return 'services';
  }
  if (!(await requestNotificationPermission())) {
    await reportSignal(...signalFor('notifications'), 0);
    return 'notifications';
  }
  return 'ready';
}

/**
 * Whether this app process has started the recording itself. After a phone
 * restart or an app update, Android can bring a recording back with no
 * foreground service — and so no notification — while the app is closed
 * (expo-location starts the service only with the app in front). The boot
 * and update restarts are switched off (plugins/withoutTaskRestartOnBoot.js);
 * this is the second fence: the first time the app is in front in a
 * process, a recording that should run is started again, notification and
 * all, even if Android says one is running.
 */
let startedThisProcess = false;

async function startRecording(kind: 'STARTED' | 'RESUMED' | null): Promise<boolean> {
  // Never without a notification the person can see (D5), whoever calls.
  if (!(await notificationsAllowed())) {
    await reportSignal(...signalFor('notifications'), 0);
    return false;
  }
  try {
    await Location.startLocationUpdatesAsync(ROUTE_TASK, {
      // Satellites, kept locked: see the note at the top of this file.
      accuracy: Location.Accuracy.BestForNavigation,
      timeInterval: FIX_EVERY_MS,
      // Zero: fixes keep coming even when standing still, so silence
      // always means something stopped — never that nobody moved.
      distanceInterval: 0,
      // In the background, Android collects the fixes and hands them over
      // once a minute: the GPS stays on, the app sleeps in between.
      deferredUpdatesInterval: DELIVER_EVERY_MS,
      pausesUpdatesAutomatically: false,
      activityType: Location.ActivityType.OtherNavigation,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'Route sharing is on',
        notificationBody: 'FlowHRMS records your work route until you check out.',
        notificationColor: '#6366F1',
        killServiceOnDestroy: false,
      },
    });
    await withQueue((q) => {
      q.optionsVersion = OPTIONS_VERSION;
    });
    startedThisProcess = true;
    startMotion();
    if (kind) await reportSignal(kind, null, 0);
    return true;
  } catch (err) {
    await reportSignal('PERMISSION_DENIED', err instanceof Error ? err.message.slice(0, 200) : null, 0);
    return false;
  }
}

export async function fetchRouteStatus(): Promise<RouteStatus | null> {
  const res = await apiClient<{ ok: boolean; data?: RouteStatus }>('/route/status');
  return res.data?.ok && res.data.data ? res.data.data : null;
}

export async function setRouteConsent(granted: boolean): Promise<{ ok: boolean; message: string }> {
  const res = await apiClient<{ ok: boolean; message?: string; error?: string }>('/route/consent', {
    method: 'POST',
    body: JSON.stringify({ granted }),
  });
  return res.data?.ok
    ? { ok: true, message: res.data.message ?? 'Saved.' }
    : { ok: false, message: res.error ?? res.data?.error ?? "Couldn't save your choice." };
}

export type RouteState =
  | { kind: 'off' }
  | { kind: 'recording'; since: string | null }
  /** Enrolled and checked in, but something needs the person: agree, or allow location. */
  | { kind: 'needs'; need: 'consent' | PermissionState; status: RouteStatus };

/**
 * Bring the phone in line with the server: record when it should, stop
 * when it shouldn't. Never asks for anything — check-in and the red pill ask
 * Android for what's missing (lib/route-context.tsx). Safe to call often.
 */
/**
 * Whether the server's last answer was the after-hours watch, so a phone
 * that is offline during the watch keeps the screens' state hidden ('off')
 * rather than showing a recording pill after the day has closed.
 */
let lastAnswerWasWatch = false;

export async function syncRouteTracking(): Promise<RouteState> {
  if (Platform.OS === 'web') return { kind: 'off' };
  const status = await fetchRouteStatus();
  const running = await isRecording();
  if (!status) {
    // Offline: keep doing whatever we were doing; the queue waits.
    if (running && lastAnswerWasWatch) return { kind: 'off' };
    return running ? { kind: 'recording', since: null } : { kind: 'off' };
  }
  // After the automatic check-out (no open day) the server may still want
  // the route until a time (`watch`). It answers record: false then, so
  // older builds stop; this one keys off `watch` instead. That only keeps
  // a recording that is already running going: nothing is started,
  // nothing is asked for and nothing is shown after hours — the state
  // stays 'off', which only the screens read (the recording and its
  // uploads run in the background task). The server's "stop" ends it as
  // before.
  const watchOnly = !status.dayOpen && status.watch != null && status.stopReason === null;
  lastAnswerWasWatch = watchOnly;
  if (watchOnly) {
    if (!running) return { kind: 'off' };
    const perms = await permissionState();
    if (perms !== 'ready') {
      // Notifications refused, or switched to Approximate: stop now.
      if (perms === 'notifications' || perms === 'precise') await stopRecording();
      await reportSignal(...signalFor(perms));
      await flushRoute(true);
      return { kind: 'off' };
    }
    if ((await withQueue((q) => q.optionsVersion)) !== OPTIONS_VERSION) await startRecording('RESUMED');
    // Running, but not started by this process: start it again in front,
    // so its notification shows.
    else if (!startedThisProcess) await startRecording(null);
    else startMotion();
    await flushRoute(true);
    return { kind: 'off' };
  }
  if (!status.record) {
    if (running) {
      await reportSignal('STOPPED', status.stopReason, 0);
      await flushRoute(true);
      await stopRecording();
    }
    if (status.enrolled && status.dayOpen && !status.consented) {
      await reportSignal('CONSENT_MISSING');
      await flushRoute(true);
      return { kind: 'needs', need: 'consent', status };
    }
    return { kind: 'off' };
  }
  const perms = await permissionState();
  if (perms !== 'ready') {
    // Notifications refused, or switched to Approximate, mid-day: stop now.
    // The first would record unseen, the second a useless route.
    if (running && (perms === 'notifications' || perms === 'precise')) await stopRecording();
    await reportSignal(...signalFor(perms));
    await flushRoute(true);
    return { kind: 'needs', need: perms, status };
  }
  // "Physical activity" is never asked from here: that would be a system
  // prompt out of the blue, with nothing on screen to explain it (D7).
  // People who turned sharing on before steps were recorded get an
  // explanation first (motionNeedsExplaining / askForMotion, called from
  // lib/route-context.tsx).
  if (!running) await startRecording('RESUMED');
  else if ((await withQueue((q) => q.optionsVersion)) !== OPTIONS_VERSION) await startRecording('RESUMED');
  // Running, but not started by this process (a restart after reboot or an
  // update): start it again in front, so its notification shows.
  else if (!startedThisProcess) await startRecording(null);
  else startMotion();
  await flushRoute(true);
  return { kind: 'recording', since: status.checkInAt };
}

/**
 * Whether to explain, then ask for, "Physical activity": Android would show
 * the prompt and it was never asked (the person turned sharing on before
 * steps were recorded). Optional throughout: refusing changes nothing else.
 */
export async function motionNeedsExplaining(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  if (await withQueue((q) => q.motionAsked)) return false;
  if (!motionPermissionMissing()) {
    // Already allowed, or nothing to ask: never explain it.
    await withQueue((q) => {
      q.motionAsked = true;
    });
    return false;
  }
  return true;
}

/** After the explanation: ask once (`ask`), or remember "Not now". */
export async function askForMotion(ask: boolean): Promise<void> {
  await withQueue((q) => {
    q.motionAsked = true;
  });
  if (!ask) return;
  await requestMotionPermission();
  if (await isRecording()) startMotion();
}

/** After the person agrees on the disclosure screen: ask, then start. */
export async function turnOnRouteSharing(): Promise<RouteState> {
  const perms = await requestPermissions();
  const status = await fetchRouteStatus();
  if (perms !== 'ready') {
    await flushRoute(true);
    return status ? { kind: 'needs', need: perms, status } : { kind: 'off' };
  }
  // Optional: steps and activity. Refusing changes nothing else.
  await withQueue((q) => {
    q.motionAsked = true;
  });
  await requestMotionPermission();
  // Only with a day open: the after-hours watch never starts a recording.
  const recordNow = Boolean(status?.record && status.dayOpen);
  if (recordNow && !(await isRecording())) await startRecording('STARTED');
  await flushRoute(true);
  return recordNow && status ? { kind: 'recording', since: status.checkInAt } : { kind: 'off' };
}

/**
 * Signing out, or being signed out: stop recording and forget the queue.
 *
 * `send`: while the session still works, send what's waiting first, so the
 * day isn't missing it. False when the server has already refused the
 * session (there is no one to send it as).
 */
export async function stopRouteSharingOnSignOut(send = true): Promise<void> {
  if (Platform.OS === 'web') return;
  if (send && (await hasSession())) {
    if (await isRecording()) await reportSignal('STOPPED', 'signed_out', 0);
    await flushRoute(true).catch(() => null);
  }
  await stopRecording();
  await clearQueue();
}

/**
 * "Stop sharing my route": the person withdraws the optional route consent
 * (the employee notice's `work_route` purpose). What was recorded with
 * consent is sent first, then the choice is saved, then recording stops.
 * Checking in carries on as before. Turning it back on is the disclosure
 * screen (app/route-consent.tsx) again.
 */
export async function withdrawRouteConsent(): Promise<{ ok: boolean; message: string }> {
  if (Platform.OS !== 'web') {
    if (await isRecording()) await reportSignal('STOPPED', 'no_consent', 0);
    await flushRoute(true).catch(() => null);
  }
  const res = await setRouteConsent(false);
  if (!res.ok) return res;
  if (Platform.OS !== 'web') {
    await stopRecording();
    // Anything recorded in the moment between sending and stopping.
    await flushRoute(true).catch(() => null);
  }
  return res;
}

/** Check-out: send everything and stop. The server would say "stop" anyway. */
export async function stopRouteSharingAtCheckOut(): Promise<void> {
  if (Platform.OS === 'web') return;
  if (await isRecording()) {
    await reportSignal('STOPPED', 'checked_out', 0);
    await stopRecording();
  }
  await flushRoute(true);
}
