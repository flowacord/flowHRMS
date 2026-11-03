import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * app.json, plus what can't live in it.
 *
 * - The Google Maps key for Android (ROUTE-TRACKING.md §7). The key is
 *   restricted in Google Cloud to this app's package and signing
 *   certificate, so it is safe inside the APK; it comes from the build
 *   environment (EAS environment variable GOOGLE_MAPS_ANDROID_API_KEY)
 *   rather than the repository. Without it the build still works: the route
 *   screens show their timeline and say the map can't be shown.
 * - Firebase's google-services.json, which Android needs to receive push
 *   notifications. It stays out of this public repository: EAS builds get it
 *   from the file variable GOOGLE_SERVICES_JSON (for a local build, point it
 *   at the git-ignored ./google-services.json). Without it the build still
 *   works, just without push.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const key = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim();
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON?.trim() || undefined;
  return {
    ...(config as ExpoConfig),
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
    plugins: [...(config.plugins ?? []), ["react-native-maps", key ? { androidGoogleMapsApiKey: key } : {}]],
    extra: { ...config.extra, mapsConfigured: Boolean(key), pushConfigured: Boolean(googleServicesFile) },
  };
};
