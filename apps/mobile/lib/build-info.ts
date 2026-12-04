import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

/**
 * Which code this phone is running, for the line at the bottom of the Menu.
 *
 * - `commit` comes from app.config.ts (`extra.gitCommit`). An over-the-air
 *   update carries its own copy of the config, so after an update it shows
 *   the commit the update was published from, while the app version and
 *   build number still describe the store build underneath.
 * - `source` says whether the JavaScript is the one inside the store build or
 *   a downloaded update; `updateId` and `updatedAt` identify that update (the
 *   same id `eas update` prints and the expo.dev Updates page lists).
 *
 * A downloaded update is used from the next time the app opens, so the commit
 * may lag behind what was just published until the app is closed and reopened.
 */
export interface BuildInfo {
  version: string;
  /** Android versionCode / iOS build number of the store build. */
  buildNumber: string;
  commit: string;
  source: 'update' | 'store build' | 'development';
  updateId: string | null;
  updatedAt: Date | null;
  channel: string | null;
  runtimeVersion: string | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getBuildInfo(): BuildInfo {
  const extra = Constants.expoConfig?.extra as { gitCommit?: string } | undefined;
  const enabled = Updates.isEnabled;
  const downloaded = enabled && !Updates.isEmbeddedLaunch && !Updates.isEmergencyLaunch;
  return {
    version: Constants.expoConfig?.version ?? '?',
    buildNumber: Constants.nativeBuildVersion ?? '?',
    commit: extra?.gitCommit ?? 'unknown',
    source: !enabled ? 'development' : downloaded ? 'update' : 'store build',
    updateId: downloaded ? Updates.updateId ?? null : null,
    updatedAt: downloaded ? Updates.createdAt ?? null : null,
    channel: enabled ? Updates.channel ?? null : null,
    runtimeVersion: enabled ? Updates.runtimeVersion ?? null : null,
  };
}

/** "4 Dec, 11:45" in the phone's own time zone. */
export function formatUpdateTime(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${hh}:${mm}`;
}

/** The two short lines for the footer. */
export function buildInfoLines(info: BuildInfo = getBuildInfo()): string[] {
  const first = `v${info.version} (${info.buildNumber}) · ${info.commit}`;
  if (info.source === 'update') {
    const id = info.updateId ? info.updateId.slice(0, 8) : '?';
    const when = info.updatedAt ? ` · ${formatUpdateTime(info.updatedAt)}` : '';
    return [first, `Update ${id}${when}`];
  }
  if (info.source === 'development') return [first, 'Development build'];
  return [first, 'Store build, no update installed'];
}
