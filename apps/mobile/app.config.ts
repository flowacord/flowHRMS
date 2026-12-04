import type { ConfigContext, ExpoConfig } from "expo/config";
import { execSync } from "node:child_process";
import otaFlags from "./ota-flags.json";

/**
 * app.json, plus what can't live in it.
 *
 * - The Google Maps keys (ROUTE-TRACKING.md §7). Google Maps on both phones,
 *   never Apple Maps (owner, 27 Nov 2026). Each key is restricted in Google
 *   Cloud to this app (Android: package + signing certificate; iOS: bundle
 *   id com.flowhrms.app), so it is safe inside the app; they come from the
 *   build environment (EAS environment variables GOOGLE_MAPS_ANDROID_API_KEY
 *   and GOOGLE_MAPS_IOS_API_KEY) rather than the repository. Without a key
 *   the build still works: the route screens show their timeline and say the
 *   map can't be shown.
 * - Firebase's google-services.json, which Android needs to receive push
 *   notifications. It stays out of this public repository: EAS builds get it
 *   from the file variable GOOGLE_SERVICES_JSON (for a local build, point it
 *   at the git-ignored ./google-services.json). Without it the build still
 *   works, just without push. iPhones get push through Apple (APNs), set up
 *   by EAS credentials; nothing is needed here.
 *
 * Over-the-air updates (docs/md/mobile/OTA-UPDATES.md) carry their own copy
 * of `extra`, and are published from a computer that has none of the keys.
 * So `npm run update:*` sets FLOWHRMS_PUBLISHING_UPDATE=1 and the flags come
 * from ota-flags.json: what the store builds of this app version actually
 * contain. Without that, one update would switch maps and push off on every
 * phone, or switch on a map the phone's build can't draw.
 */
/**
 * The commit this build or update was made from, shown at the bottom of the
 * Menu (lib/build-info.ts) so anyone can check which code a phone runs.
 * EAS store builds give it as EAS_BUILD_GIT_COMMIT_HASH; `npm run update:*`
 * and local builds run in the repository, so git knows it (the update script
 * refuses uncommitted changes, so it is exact). "unknown" if neither works.
 */
function gitCommit(): string {
  const fromEas = process.env.EAS_BUILD_GIT_COMMIT_HASH?.trim();
  if (fromEas) return fromEas.slice(0, 7);
  try {
    return execSync("git rev-parse --short=7 HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "unknown";
  } catch {
    return "unknown";
  }
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const androidKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim();
  const iosKey = process.env.GOOGLE_MAPS_IOS_API_KEY?.trim();
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON?.trim() || undefined;
  const update = process.env.FLOWHRMS_PUBLISHING_UPDATE === "1";

  // A production store build must contain every map ota-flags.json promises
  // to updates; otherwise an update would switch on a Google map the build
  // can't draw. Stop the build instead (EAS sets these variables).
  if (process.env.EAS_BUILD === "true" && process.env.EAS_BUILD_PROFILE === "production") {
    const platform = process.env.EAS_BUILD_PLATFORM;
    if (platform === "ios" && otaFlags.iosMaps && !iosKey) {
      throw new Error("GOOGLE_MAPS_IOS_API_KEY is not set for this production build, but ota-flags.json says iPhones have Google Maps. Add the key in EAS environment variables (docs/md/mobile/IOS-APP-STORE.md).");
    }
    if (platform === "android" && otaFlags.androidMaps && !androidKey) {
      throw new Error("GOOGLE_MAPS_ANDROID_API_KEY is not set for this production build, but ota-flags.json says Android has Google Maps.");
    }
  }

  const mapsProps: Record<string, string> = {};
  if (androidKey) mapsProps.androidGoogleMapsApiKey = androidKey;
  if (iosKey) mapsProps.iosGoogleMapsApiKey = iosKey;

  return {
    ...(config as ExpoConfig),
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
    plugins: [...(config.plugins ?? []), ["react-native-maps", mapsProps]],
    extra: {
      ...config.extra,
      gitCommit: gitCommit(),
      mapsConfigured: update ? otaFlags.androidMaps : Boolean(androidKey),
      iosMapsConfigured: update ? otaFlags.iosMaps : Boolean(iosKey),
      pushConfigured: update ? otaFlags.androidPush : Boolean(googleServicesFile),
    },
  };
};
