import { useEffect } from 'react';
import { AppState } from 'react-native';
import * as Updates from 'expo-updates';

/**
 * Over-the-air updates (docs/md/mobile/OTA-UPDATES.md).
 *
 * expo-updates already checks each time the app starts (app.json
 * "checkAutomatically": "ON_LOAD") and never makes anyone wait for it
 * ("fallbackToCacheTimeout": 0). People leave FlowHRMS open for days, so this
 * also checks when the app comes back to the screen, at most every
 * 30 minutes, and downloads in the background. A downloaded update is used
 * from the next time the app opens — never swapped in under someone halfway
 * through a check-in or a form.
 */
const MIN_GAP_MS = 30 * 60 * 1000;
let lastCheck = 0;
let checking = false;

async function fetchIfNewer(): Promise<void> {
  if (!Updates.isEnabled || checking || Date.now() - lastCheck < MIN_GAP_MS) return;
  checking = true;
  lastCheck = Date.now();
  try {
    const result = await Updates.checkForUpdateAsync();
    if (result.isAvailable) await Updates.fetchUpdateAsync();
  } catch {
    // Offline, or the update server is unreachable: the app keeps the
    // version it has and tries again next time.
  } finally {
    checking = false;
  }
}

export function useBackgroundUpdates(): void {
  useEffect(() => {
    if (!Updates.isEnabled) return; // development builds and Expo Go
    lastCheck = Date.now(); // the launch check has just run
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void fetchIfNewer();
    });
    return () => sub.remove();
  }, []);
}
