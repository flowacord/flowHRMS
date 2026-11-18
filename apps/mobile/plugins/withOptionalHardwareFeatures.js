/**
 * Hardware the app can use but does not need, declared optional so Google
 * Play does not hide FlowHRMS from devices without it (Play Console: "Required
 * hardware feature declarations are restricting your app's availability").
 *
 * Neither feature is written anywhere as a <uses-feature>; Play infers them
 * as REQUIRED unless the manifest says otherwise:
 *
 * - android.hardware.screen.portrait: implied by
 *   android:screenOrientation="portrait" on MainActivity, which comes from
 *   "orientation": "portrait" in app.json. The app stays portrait-only; this
 *   only stops Play excluding devices that can't report a portrait screen
 *   (some tablets, Chromebooks, Android XR).
 * - android.hardware.wifi: implied by the ACCESS_WIFI_STATE permission, which
 *   the expo-network package adds. The permission stays; the app works on
 *   mobile data alone.
 *
 * `android/` is generated on every EAS build (it is git-ignored), so this
 * has to be a config plugin: an edit to a generated AndroidManifest.xml would
 * be lost. If a declaration with the same name already exists, it is made
 * optional in place rather than duplicated.
 */
const { withAndroidManifest } = require('expo/config-plugins');

const OPTIONAL_FEATURES = ['android.hardware.screen.portrait', 'android.hardware.wifi'];

module.exports = function withOptionalHardwareFeatures(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    const features = (manifest['uses-feature'] = manifest['uses-feature'] ?? []);
    for (const name of OPTIONAL_FEATURES) {
      const existing = features.filter((f) => f.$?.['android:name'] === name);
      if (existing.length === 0) {
        features.push({ $: { 'android:name': name, 'android:required': 'false' } });
      } else {
        for (const f of existing) f.$['android:required'] = 'false';
        // Never two declarations of the same feature.
        for (const extra of existing.slice(1)) features.splice(features.indexOf(extra), 1);
      }
    }
    return cfg;
  });
};
