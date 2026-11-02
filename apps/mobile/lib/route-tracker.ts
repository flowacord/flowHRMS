import { Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as Battery from 'expo-battery';
import * as FileSystem from 'expo-file-system/legacy';
import { apiClient } from './api';

/**
 * Route tracking on the phone (ROUTE-TRACKING.md §3).
 *
 * From check-in to check-out, for people whose company switched it on and
 * who agreed, Android records a fix about once a minute through a
 * foreground service — with its notification showing the whole time — and
 * this file queues the fixes and sends them in batches. The server decides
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
const BATCH_POINTS = 10;
const BATCH_EVERY_MS = 3 * 60_000;
/** Never keep more than this many unsent (about 3 days of one a minute). */
const QUEUE_MAX = 4_500;
const SEND_MAX = 200;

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
}

interface QueuedSignal {
  at: string;
  kind: SignalKind;
  detail: string | null;
}

interface Queue {
  points: QueuedPoint[];
  signals: QueuedSignal[];
  lastSentAt: number;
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
  const empty: Queue = { points: [], signals: [], lastSentAt: 0, lastSignal: {} };
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return empty;
  try {
    const info = await FileSystem.getInfoAsync(QUEUE_FILE);
    if (!info.exists) return empty;
    const parsed = JSON.parse(await FileSystem.readAsStringAsync(QUEUE_FILE)) as Partial<Queue>;
    return {
      points: Array.isArray(parsed.points) ? parsed.points : [],
      signals: Array.isArray(parsed.signals) ? parsed.signals : [],
      lastSentAt: typeof parsed.lastSentAt === 'number' ? parsed.lastSentAt : 0,
      lastSignal: parsed.lastSignal && typeof parsed.lastSignal === 'object' ? parsed.lastSignal : {},
    };
  } catch {
    return empty;
  }
}

async function writeQueue(q: Queue): Promise<void> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return;
  if (q.points.length > QUEUE_MAX) q.points = q.points.slice(-QUEUE_MAX);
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
      if (!due || (q.points.length === 0 && q.signals.length === 0)) return null;
      return { points: q.points.slice(0, SEND_MAX), signals: q.signals.slice(0, 50) };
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
      const sentSignals = new Set(batch.signals.map((s) => `${s.at}|${s.kind}`));
      q.points = q.points.filter((p) => !sentPoints.has(p.at));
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
  const battery = await batteryPct();
  await withQueue((q) => {
    for (const loc of locations) {
      q.points.push({
        at: new Date(loc.timestamp).toISOString(),
        lat: loc.coords.latitude,
        lng: loc.coords.longitude,
        accuracyM: loc.coords.accuracy ?? null,
        speedMps: loc.coords.speed !== null && loc.coords.speed >= 0 ? loc.coords.speed : null,
        isMocked: Boolean((loc as { mocked?: boolean }).mocked),
        batteryPct: battery,
      });
    }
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
  if (await isRecording()) {
    try {
      await Location.stopLocationUpdatesAsync(ROUTE_TASK);
    } catch {}
  }
}

export type PermissionState = 'ready' | 'foreground' | 'background' | 'services';

/** What's missing before recording can run, without asking for anything. */
export async function permissionState(): Promise<PermissionState> {
  if (!(await Location.hasServicesEnabledAsync().catch(() => true))) return 'services';
  const fg = await Location.getForegroundPermissionsAsync();
  if (fg.status !== 'granted') return 'foreground';
  const bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== 'granted') return 'background';
  return 'ready';
}

/** Ask for what's missing. Android shows "Allow all the time" in system settings. */
export async function requestPermissions(): Promise<PermissionState> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') {
    await reportSignal('PERMISSION_DENIED', null, 0);
    return 'foreground';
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
  return 'ready';
}

async function startRecording(kind: 'STARTED' | 'RESUMED'): Promise<boolean> {
  try {
    await Location.startLocationUpdatesAsync(ROUTE_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 60_000,
      // Zero: a fix every minute even when standing still, so silence
      // always means something stopped — never that nobody moved.
      distanceInterval: 0,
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
    await reportSignal(kind, null, 0);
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
 * when it shouldn't. Never asks for anything — screens decide when to show
 * the disclosure (app/route-consent.tsx). Safe to call often.
 */
export async function syncRouteTracking(): Promise<RouteState> {
  if (Platform.OS === 'web') return { kind: 'off' };
  const status = await fetchRouteStatus();
  const running = await isRecording();
  if (!status) {
    // Offline: keep doing whatever we were doing; the queue waits.
    return running ? { kind: 'recording', since: null } : { kind: 'off' };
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
    await reportSignal(
      perms === 'services' ? 'LOCATION_OFF' : perms === 'background' ? 'BACKGROUND_DENIED' : 'PERMISSION_DENIED',
    );
    await flushRoute(true);
    return { kind: 'needs', need: perms, status };
  }
  if (!running) await startRecording('RESUMED');
  await flushRoute(true);
  return { kind: 'recording', since: status.checkInAt };
}

/** After the person agrees on the disclosure screen: ask, then start. */
export async function turnOnRouteSharing(): Promise<RouteState> {
  const perms = await requestPermissions();
  const status = await fetchRouteStatus();
  if (perms !== 'ready') {
    await flushRoute(true);
    return status ? { kind: 'needs', need: perms, status } : { kind: 'off' };
  }
  if (status?.record && !(await isRecording())) await startRecording('STARTED');
  await flushRoute(true);
  return status?.record ? { kind: 'recording', since: status.checkInAt } : { kind: 'off' };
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
