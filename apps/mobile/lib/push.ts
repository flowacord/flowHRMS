import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { apiClient } from './api';

/**
 * Push notifications on this phone (docs/md/PUSH-NOTIFICATIONS.md §2).
 *
 * After sign-in the app asks Android for permission once, gets this phone's
 * Expo push token, and tells the server it belongs to whoever is signed in,
 * in their current company. Signing out takes it back, on the server and on
 * the phone, so a shared phone never buzzes for the last person.
 *
 * A build without Firebase's config (no GOOGLE_SERVICES_JSON on EAS, or
 * Expo Go) can't get a token on Android: it skips all of this quietly.
 */

const STORAGE_KEY = 'flowhrms_push_token';

/** Shown while the app is open too, not only in the background. */
if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

function canPush(): boolean {
  if (Platform.OS === 'web' || !Device.isDevice) return false;
  if (Platform.OS === 'android' && !Constants.expoConfig?.extra?.pushConfigured) return false;
  return true;
}

/**
 * Ask (once — Android stops offering after a refusal), then register. Safe
 * to call on every opening: the server just updates the phone's row.
 */
export async function registerForPush(): Promise<void> {
  if (!canPush()) return;
  try {
    if (Platform.OS === 'android') {
      // Matches channelId "default" in the server's messages (lib/push/expo.ts).
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Notifications',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) {
      permission = await Notifications.requestPermissionsAsync();
    }
    if (!permission.granted) return;

    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    const res = await apiClient<{ ok: boolean }>('/push/devices', {
      method: 'POST',
      body: JSON.stringify({ token, platform: Platform.OS }),
    });
    if (res.data?.ok) await SecureStore.setItemAsync(STORAGE_KEY, token);
  } catch {
    // No token, no network, or no permission: try again next opening.
  }
}

/**
 * Signing out. The stored token is forgotten first, so a 401 here (which
 * signs out again) finds nothing left to do. Then the phone itself stops
 * accepting pushes, even if the server couldn't be told.
 */
export async function unregisterPush(): Promise<void> {
  if (Platform.OS === 'web') return;
  let token: string | null = null;
  try {
    token = await SecureStore.getItemAsync(STORAGE_KEY);
    await SecureStore.deleteItemAsync(STORAGE_KEY);
  } catch {}
  if (!token) return;
  try {
    await apiClient('/push/devices', { method: 'DELETE', body: JSON.stringify({ token }) });
  } catch {}
  try {
    await Notifications.unregisterForNotificationsAsync();
  } catch {}
}

/**
 * Where a tapped notification opens. Notices carry the website's link
 * (lib/notifications on the server); the app has its own screens, so each
 * area maps to the nearest one, and anything else opens home.
 */
export function appPathFor(href: unknown): string {
  if (typeof href !== 'string' || !href.startsWith('/')) return '/(tabs)';
  const path = href.split(/[?#]/)[0];
  const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
  // Overtime waiting for a decision: the Overtime screen opens on Team, or
  // on Mine for someone with no team list to decide (app/overtime.tsx).
  if (under('/admin/attendance/overtime')) return '/overtime?tab=team';
  // The same request for an approver without the admin area: the web sends
  // them to Team overtime on their Attendance page (overtimeHref).
  if (path === '/attendance' && /[?&]overtime=/.test(href)) return '/overtime?tab=team';
  if (under('/attendance') || under('/admin/attendance')) return '/(tabs)/attendance';
  if (under('/leave') || under('/admin/leave')) return '/(tabs)/leave';
  if (under('/tasks') || under('/admin/tasks')) return '/(tabs)/tasks';
  if (under('/admin/field-visits')) return '/team-routes';
  if (under('/field-visits') || under('/my-day')) return '/field-visits';
  if (under('/account')) return '/account';
  // A number change waiting for a decision (lib/users/mobile-change/policy.ts mobileChangeHref).
  if (under('/mobile-changes')) return '/mobile-changes';
  return '/(tabs)';
}

/**
 * The notification the person last tapped to open the app (or while it was
 * open), if any. expo-notifications' own hook throws on web, where there
 * are no push notifications; this one stays null there.
 */
export function useTappedNotification(): Notifications.NotificationResponse | null {
  const [response, setResponse] = useState<Notifications.NotificationResponse | null>(null);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    try {
      setResponse(Notifications.getLastNotificationResponse());
    } catch {}
    const sub = Notifications.addNotificationResponseReceivedListener(setResponse);
    return () => sub.remove();
  }, []);
  return response;
}

/** Handled: don't open it again next time the app starts. */
export function forgetTappedNotification(): void {
  try {
    Notifications.clearLastNotificationResponse();
  } catch {}
}
