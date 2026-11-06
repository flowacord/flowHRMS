/**
 * Declares FlowHRMS to Google Play as an employee monitoring app
 * (docs/md/PLAY-LOCATION-DECLARATIONS.md, D12 — decided 6 Nov 2026).
 *
 * Route tracking sends an employee's location to their employer, which
 * Play's Stalkerware and Monitoring Applications policy allows only in apps
 * built for enterprise management of employees, and only when the manifest
 * of every version code, on every track, carries:
 *
 *   <meta-data android:name="isMonitoringTool" android:value="enterprise_management" />
 *
 * (Play Console Help, "Use of the isMonitoringTool Flag",
 * https://support.google.com/googleplay/android-developer/answer/12955211).
 * The store description must say the same thing (employee management and
 * monitoring), or the flag and the listing won't match.
 */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

module.exports = function withMonitoringToolFlag(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, 'isMonitoringTool', 'enterprise_management');
    return cfg;
  });
};
