import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import { Ban, BellRing, CalendarClock, ExternalLink, Eye, MapPinned, Route, ShieldCheck, Trash2 } from 'lucide-react-native';
import { LEGAL_URLS, openWebPage } from '@/lib/legal';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { useRouteTracking } from '@/lib/route-context';
import {
  fetchRouteStatus,
  permissionState,
  requestNotificationPermission,
  setRouteConsent,
  turnOnRouteSharing,
  type PermissionState,
  type RouteStatus,
} from '@/lib/route-tracker';

/**
 * Route sharing — the disclosure shown before any system prompt (Google
 * Play's "prominent disclosure" for background location; ROUTE-TRACKING.md
 * §3). Says what is recorded, when (including in the background, with the
 * app closed), why, who sees it, that it isn't sold or used for ads, and
 * for how long, then asks: location first, then (Android 13+)
 * notifications, so the recording notice can always be seen. Saying no
 * never stops anyone checking in.
 */
export default function RouteConsentScreen() {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const toast = useToast();
  const { notNow } = useRouteTracking();
  const [status, setStatus] = useState<RouteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [need, setNeed] = useState<PermissionState | null>(null);

  useEffect(() => {
    fetchRouteStatus().then(setStatus);
  }, []);

  const finish = useCallback(async () => {
    setBusy(true);
    const state = await turnOnRouteSharing();
    setBusy(false);
    if (state.kind === 'recording') {
      toast.success('Route sharing is on', 'Recorded until you check out.');
      router.back();
    } else if (state.kind === 'needs' && state.need !== 'consent') {
      setNeed(state.need);
    } else {
      toast.info('Saved', 'Your route will be shared from your next check-in.');
      router.back();
    }
  }, [router, toast]);

  // Back from system settings: carry on if the missing permission is now there.
  useEffect(() => {
    if (!need) return;
    const sub = AppState.addEventListener('change', async (s) => {
      if (s === 'active' && (await permissionState()) === 'ready') {
        setNeed(null);
        finish();
      }
    });
    return () => sub.remove();
  }, [need, finish]);

  async function agree() {
    setBusy(true);
    if (!status?.consented) {
      const res = await setRouteConsent(true);
      if (!res.ok) {
        setBusy(false);
        toast.error("Couldn't save your choice", res.message);
        return;
      }
    }
    await finish();
  }

  async function fix() {
    if (need === 'services') {
      try {
        await Location.enableNetworkProviderAsync();
      } catch {}
      if ((await permissionState()) === 'ready') return finish();
    }
    // Android may still offer its own prompt once more; otherwise Settings.
    if (need === 'notifications' && (await requestNotificationPermission())) return finish();
    Linking.openSettings();
  }

  async function notNowPressed() {
    await notNow();
    router.back();
  }

  const retentionDays = status?.retentionDays ?? 60;

  const points = [
    { icon: CalendarClock, title: 'Only during work', body: 'From the moment you check in until you check out. Never before, never after, never on days off.' },
    {
      icon: MapPinned,
      title: 'What is recorded',
      body: 'Your location every few seconds (about once a minute while you’re still), your battery level, and whether location was switched off or a fake-location app was used. If you also allow Physical activity: your steps, which way the phone faces, and whether you’re walking or in a vehicle — so your route is followed where GPS can’t reach. Separately, checking in or out records where you are at that moment, and so does marking a field visit if you allowed it.',
    },
    {
      icon: BellRing,
      title: 'Always visible',
      body: 'A notification stays on your phone the whole time it records, and it stops by itself when you check out. Route sharing needs notifications allowed for FlowHRMS, so you can always see when your route is recorded — without them it doesn’t record.',
    },
    {
      icon: Eye,
      title: 'Who sees it',
      body: 'You, your reporting manager, the head of your department, your company’s owner and admins, and anyone else your company allows to see everyone’s field visits. You see your own route exactly as they do.',
    },
    {
      icon: Ban,
      title: 'Not sold, not for ads',
      body: 'Your location is never sold, never shared for advertising and never used for ads. It goes only to your company, through FlowHRMS. Flowacord, which runs FlowHRMS, processes it only to provide the service.',
    },
    { icon: Trash2, title: 'How long', body: `Route points are deleted after ${retentionDays} days. The day’s summary — distance, stops, times — stays with your attendance.` },
    { icon: ShieldCheck, title: 'Working hours only', body: 'Your company records the route of everyone except its owner, as set out in the employee notice you agreed to — from check-in to check-out, never in your own time.' },
  ];

  const needText: Record<PermissionState, { title: string; body: string; button: string }> = {
    foreground: {
      title: 'Location is blocked for FlowHRMS',
      body: 'Open Settings → Permissions → Location and choose “Allow all the time”.',
      button: 'Open settings',
    },
    precise: {
      title: 'Turn on Precise location',
      body: 'Your route needs your exact location — an approximate one can be off by a kilometre or more, so nothing is recorded with it. Open Settings → Permissions → Location and turn on “Use precise location”.',
      button: 'Open settings',
    },
    notifications: {
      title: 'Turn on notifications for FlowHRMS',
      body: 'Route sharing needs notifications so you can always see when your route is recorded. Nothing is recorded until they’re on. Open Settings → Notifications and allow them for FlowHRMS.',
      button: 'Open settings',
    },
    background: {
      title: 'One more step: “Allow all the time”',
      body: 'Android needs this so your route keeps recording while the app is closed. Open Settings → Permissions → Location and choose “Allow all the time”.',
      button: 'Open settings',
    },
    services: {
      title: 'Your phone’s location is off',
      body: 'Turn on location (GPS) so your route can be recorded.',
      button: 'Turn on location',
    },
    ready: { title: '', body: '', button: '' },
  };

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'left', 'right', 'bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.hero, { backgroundColor: t.colors.brandPrimarySubtle }]}>
          <Route size={30} color={t.colors.brandPrimary} />
        </View>
        <Text style={[styles.title, { color: t.colors.textPrimary }]}>Share your work route</Text>
        <Text style={[styles.lede, { color: t.colors.textSecondary }]}>
          Your company records the route of its field team during working hours, so travel and visits are counted fairly.
          FlowHRMS collects your location data in the background to record your work route — even when the app is closed
          or not in use — only between check-in and check-out.
        </Text>

        <View style={[styles.card, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderSubtle }]}>
          {points.map((p, i) => (
            <View key={p.title} style={[styles.point, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.borderDefault }]}>
              <View style={[styles.pointIcon, { backgroundColor: t.colors.surfaceSunken }]}>
                <p.icon size={18} color={t.colors.brandPrimary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.pointTitle, { color: t.colors.textPrimary }]}>{p.title}</Text>
                <Text style={[styles.pointBody, { color: t.colors.textSecondary }]}>{p.body}</Text>
              </View>
            </View>
          ))}
        </View>

        {/* The full rules, before agreeing: the Privacy Policy covers route tracking. */}
        <TouchableOpacity
          style={styles.link}
          onPress={() => openWebPage(LEGAL_URLS.privacyPolicy)}
          accessibilityRole="link"
          activeOpacity={0.7}
        >
          <ExternalLink size={15} color={t.colors.brandPrimary} />
          <Text style={[styles.linkText, { color: t.colors.brandPrimary }]}>Read the Privacy Policy</Text>
        </TouchableOpacity>

        {need && need !== 'ready' && (
          <View style={[styles.need, { backgroundColor: t.colors.status.warning.bg, borderColor: t.colors.status.warning.border }]}>
            <Text style={[styles.pointTitle, { color: t.colors.status.warning.text }]}>{needText[need].title}</Text>
            <Text style={[styles.pointBody, { color: t.colors.textPrimary }]}>{needText[need].body}</Text>
          </View>
        )}
      </ScrollView>

      <View style={[styles.actions, { backgroundColor: t.colors.surfaceDefault, borderTopColor: t.colors.borderSubtle }]}>
        {need && need !== 'ready' ? (
          <Button size="lg" onPress={fix} loading={busy}>
            {needText[need].button}
          </Button>
        ) : (
          <Button size="lg" onPress={agree} loading={busy}>
            {status?.consented ? 'Turn on route sharing' : 'Agree and turn on'}
          </Button>
        )}
        <Button size="lg" variant="tertiary" onPress={notNowPressed} disabled={busy}>
          Not now
        </Button>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: 20, paddingBottom: 32, gap: 14 },
  hero: { width: 64, height: 64, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  title: { fontSize: 26, fontWeight: '800', letterSpacing: -0.4 },
  lede: { fontSize: 15, lineHeight: 22 },
  card: { borderRadius: 16, borderWidth: 1, paddingHorizontal: 16 },
  point: { flexDirection: 'row', gap: 12, paddingVertical: 14 },
  pointIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  pointTitle: { fontSize: 15, fontWeight: '700' },
  pointBody: { fontSize: 14, lineHeight: 20, marginTop: 2 },
  need: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 4 },
  actions: { padding: 16, gap: 8, borderTopWidth: 1 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 },
  linkText: { fontSize: 14, fontWeight: '600' },
});
