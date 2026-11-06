/**
 * Route tracking never restarts by itself after a phone restart or an app
 * update — only when the app is next opened, in front, with its
 * notification (PLAY-LOCATION-DECLARATIONS.md, D2).
 *
 * expo-task-manager's receiver listens for BOOT_COMPLETED and
 * MY_PACKAGE_REPLACED and re-registers background tasks. For the location
 * task that means expo-location starts updates while the app is closed —
 * and it starts the foreground service (the notification) only when the
 * app is in front. Location would be collected with nothing on screen,
 * which Google Play's background-location and foreground-service rules,
 * and our own disclosure ("a notification shows the whole time"), forbid.
 *
 * This replaces that receiver with one that keeps only the action that
 * delivers locations to the task. The app re-starts a recording that
 * should run the next time it is opened (lib/route-tracker.ts,
 * syncRouteTracking), notification and all.
 */
const { withAndroidManifest } = require('expo/config-plugins');

const RECEIVER = 'expo.modules.taskManager.TaskBroadcastReceiver';
const DELIVERY_ACTION = 'expo.modules.taskManager.TaskBroadcastReceiver.INTENT_ACTION';

module.exports = function withoutTaskRestartOnBoot(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest.$ = manifest.$ || {};
    manifest.$['xmlns:tools'] = manifest.$['xmlns:tools'] || 'http://schemas.android.com/tools';
    const app = manifest.application[0];
    app.receiver = (app.receiver || []).filter((r) => r.$['android:name'] !== RECEIVER);
    app.receiver.push({
      $: {
        'android:name': RECEIVER,
        'android:exported': 'false',
        // Replace the library's declaration whole: its intent filter goes.
        'tools:node': 'replace',
      },
      'intent-filter': [{ action: [{ $: { 'android:name': DELIVERY_ACTION } }] }],
    });
    return cfg;
  });
};
