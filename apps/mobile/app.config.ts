import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * app.json, plus what can't live in it: the Google Maps key for Android
 * (ROUTE-TRACKING.md §7). The key is restricted in Google Cloud to this
 * app's package and signing certificate, so it is safe inside the APK; it
 * comes from the build environment (EAS environment variable
 * GOOGLE_MAPS_ANDROID_API_KEY) rather than the repository.
 *
 * Without it the build still works: the route screens show their timeline
 * and say the map can't be shown.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const key = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim();
  return {
    ...(config as ExpoConfig),
    plugins: [...(config.plugins ?? []), ["react-native-maps", key ? { androidGoogleMapsApiKey: key } : {}]],
    extra: { ...config.extra, mapsConfigured: Boolean(key) },
  };
};
