import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronRight, Route, WifiOff } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { useRouteTracking } from '@/lib/route-context';
import { clock } from '@/lib/route-api';

const NEED_TEXT = {
  consent: 'You haven’t agreed to share your route',
  foreground: 'Location is blocked for FlowHRMS',
  precise: 'Needs Precise location',
  background: 'Needs “Allow all the time”',
  services: 'Your phone’s location is off',
  notifications: 'Needs notifications on, so you can see it recording',
  ready: '',
} as const;

/**
 * Under the check-in card: whether your route is being shared right now.
 * Green while recording (tap to see it), red when your company asked for it
 * and something on the phone is stopping it (tap to fix). Hidden otherwise.
 */
export function RouteStatusPill() {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const { state } = useRouteTracking();
  if (state.kind === 'off') return null;

  const recording = state.kind === 'recording';
  const tone = recording ? t.colors.status.success : t.colors.status.error;
  const title = recording ? 'Route sharing on' : 'Route not shared';
  const detail = recording
    ? state.since
      ? `Since ${clock(state.since)} · until you check out`
      : 'Until you check out'
    : `${NEED_TEXT[state.need]} · tap to fix`;

  return (
    <TouchableOpacity
      onPress={() => router.push((recording ? '/route-day' : '/route-consent') as never)}
      style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}`}
    >
      <View style={[styles.icon, { backgroundColor: t.colors.surfaceDefault }]}>
        {recording ? <Route size={16} color={tone.fg} /> : <WifiOff size={16} color={tone.fg} />}
        {recording && <View style={[styles.live, { backgroundColor: tone.fg, borderColor: t.colors.surfaceDefault }]} />}
      </View>
      <View style={styles.body}>
        <Text style={[styles.title, { color: tone.text }]}>{title}</Text>
        <Text style={[styles.detail, { color: t.colors.textSecondary }]} numberOfLines={1}>
          {detail}
        </Text>
      </View>
      <ChevronRight size={18} color={tone.text} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 14, borderWidth: 1, paddingVertical: 10, paddingHorizontal: 12, minHeight: 56 },
  icon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  live: { position: 'absolute', top: 1, right: 1, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
  body: { flex: 1, minWidth: 0 },
  title: { fontSize: 14, fontWeight: '700' },
  detail: { fontSize: 12, marginTop: 1 },
});
