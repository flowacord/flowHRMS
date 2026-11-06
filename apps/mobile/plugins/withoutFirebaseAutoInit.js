/**
 * Firebase Cloud Messaging starts only when the app asks for a push token
 * (docs/md/PLAY-DATA-SAFETY.md, decision 8).
 *
 * By default FCM creates a Firebase installation ID and a registration
 * token as soon as the app starts, and sends them to Google — before the
 * person has signed in or been asked about notifications. With auto-init
 * off, that happens only when lib/push.ts calls getExpoPushTokenAsync,
 * which it does only after sign-in and only when notifications are allowed.
 * FirebaseMessaging.getToken() does not check the auto-init flag, so push
 * keeps working; the app asks again at every opening, which also picks up a
 * refreshed token.
 *
 * Google's "Prevent auto initialization" guide asks for Analytics collection
 * off too. The app has no Firebase Analytics; the flag is set anyway so that
 * adding it later can't start collecting silently.
 */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const FLAGS = {
  firebase_messaging_auto_init_enabled: 'false',
  firebase_analytics_collection_enabled: 'false',
};

module.exports = function withoutFirebaseAutoInit(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    for (const [name, value] of Object.entries(FLAGS)) {
      AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, name, value);
    }
    return cfg;
  });
};
