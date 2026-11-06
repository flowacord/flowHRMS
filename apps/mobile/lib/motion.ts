import { PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/**
 * Steps, phone direction and activity for route tracking (ROUTE-TRACKING.md
 * §3), from the app's own Android module (modules/flowhrms-motion).
 *
 * Everything here is optional: on the web, in Expo Go, on an older build
 * without the module, or when the person refuses "Physical activity", the
 * route records exactly as before — only without dead reckoning and with
 * walk or drive guessed from speed.
 */

export type Activity = 'still' | 'walking' | 'running' | 'cycling' | 'vehicle';

export interface StepBucket {
  /** Start of the 2-second bucket, epoch ms. */
  at: number;
  steps: number;
  /** Which way the phone faced, degrees from north; null when it kept turning. */
  headingDeg: number | null;
}

interface MotionModule {
  isSupported(): boolean;
  hasPermission(): boolean;
  start(): boolean;
  stop(): void;
  drain(): StepBucket[];
  activities(sinceMs: number): Array<{ at: number; type: Activity }>;
}

const native: MotionModule | null =
  Platform.OS === 'android' ? requireOptionalNativeModule<MotionModule>('FlowhrmsMotion') : null;

function safely<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/**
 * Whether asking for "Physical activity" would show Android's prompt: the
 * module is here, Android 10+ (a runtime permission only from then), and it
 * isn't allowed yet. Callers explain it before asking (route-tracker.ts).
 */
export function motionPermissionMissing(): boolean {
  if (!native || Number(Platform.Version) < 29) return false;
  return !safely(() => native.hasPermission(), false);
}

/** Ask for "Physical activity" once. Refusing changes nothing else. */
export async function requestMotionPermission(): Promise<boolean> {
  if (!native) return false;
  if (safely(() => native.hasPermission(), false)) return true;
  if (Number(Platform.Version) < 29) return true;
  try {
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACTIVITY_RECOGNITION);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/** Start (again) if allowed — safe to call on every location batch. */
export function startMotion(): boolean {
  return native ? safely(() => native.start(), false) : false;
}

export function stopMotion(): void {
  if (native) safely(() => native.stop(), undefined);
}

/** Step buckets finished since the last call. */
export function drainSteps(): StepBucket[] {
  return native ? safely(() => native.drain(), []) : [];
}

/** What the person was doing at each of these times (epoch ms), or null when unknown. */
export function activitiesAt(times: number[]): Array<Activity | null> {
  if (!native || times.length === 0) return times.map(() => null);
  const log = safely(() => native.activities(Math.min(...times)), []);
  return times.map((t) => {
    let found: Activity | null = null;
    for (const entry of log) {
      if (entry.at <= t) found = entry.type;
      else break;
    }
    return found;
  });
}
