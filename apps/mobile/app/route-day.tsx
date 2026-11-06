import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, AppState, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BatteryLow, Radio, WifiOff } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { StatusChip } from '@/components/ui/StatusChip';
import { EmptyState } from '@/components/ui/EmptyState';
import { DayPicker, RouteHeader } from '@/components/route/RouteHeader';
import { RouteMapView } from '@/components/route/RouteMapView';
import { RouteFlags, RouteMetrics, RouteTimeline } from '@/components/route/RouteDetails';
import { RouteSharingControl } from '@/components/route/RouteSharingControl';
import { clock, routeApi, type DayRoute } from '@/lib/route-api';

/**
 * One working day's route (ROUTE-TRACKING.md §6): yours, or — for a
 * manager — someone you look after. Flags first, then the map, then the day
 * in order. Today's view looks again every minute while it's open.
 */
export default function RouteDayScreen() {
  const t = getTheme(useColorScheme());
  const params = useLocalSearchParams<{ membershipId?: string; date?: string; name?: string }>();
  const [date, setDate] = useState<string | undefined>(params.date);
  const [data, setData] = useState<DayRoute | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      const res = await routeApi.day(params.membershipId, date);
      if (res.ok) {
        setData(res.data);
        setError(null);
      } else {
        setError(res.error);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [params.membershipId, date],
  );

  useEffect(() => {
    load();
  }, [load]);

  const live = Boolean(data && data.date === data.today && data.day && data.day.checkOutAt === null);
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => {
      if (AppState.currentState === 'active') load(true);
    }, 60_000);
    return () => clearInterval(id);
  }, [live, load]);

  const self = !params.membershipId;
  const name = data?.person.name ?? params.name ?? '';
  const day = data?.day ?? null;
  // Nothing at all from the phone: no position, only silence.
  const nothing = day ? day.last === null && day.segments.every((s) => s.kind === 'gap') : false;

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'left', 'right']}>
      <RouteHeader eyebrow={self ? 'Field visits · your route' : 'Field visits · route'} title={self ? 'My route' : name || 'Route'} />
      {loading && !data ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.colors.brandPrimary} />
          <Text style={[styles.muted, { color: t.colors.textSecondary }]}>Loading the route…</Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} tintColor={t.colors.brandPrimary} />}
        >
          {data && <DayPicker date={data.date} today={data.today} onChange={setDate} />}

          {error && !data ? (
            <EmptyState title="Couldn't load the route." body={error} />
          ) : !day ? (
            <EmptyState
              title={data && data.date === data.today ? 'Not checked in yet.' : "Didn't check in that day."}
              body="A route is recorded only between check-in and check-out."
            />
          ) : !day.recorded ? (
            <EmptyState title="No route for this day." body="Route tracking wasn't on for this day." />
          ) : (
            <>
              <View style={styles.summaryRow}>
                <StatusChip
                  status={
                    nothing
                      ? { key: 'not-shared', label: 'Not shared', tone: 'error' }
                      : day.checkOutAt === null
                        ? { key: 'live', label: 'Live', tone: 'success' }
                        : { key: 'ended', label: 'Day ended', tone: 'neutral' }
                  }
                  size="sm"
                />
                <Text style={[styles.summaryText, { color: t.colors.textSecondary }]} numberOfLines={2}>
                  {`In ${clock(day.checkInAt)} · ${day.checkOutAt ? `out ${clock(day.checkOutAt)}` : 'still working'}`}
                </Text>
                {day.batteryPct !== null && day.checkOutAt === null && (
                  <View style={styles.battery}>
                    {day.batteryPct <= 15 ? <BatteryLow size={14} color={t.colors.status.warning.fg} /> : null}
                    <Text style={[styles.summaryText, { color: day.batteryPct <= 15 ? t.colors.status.warning.fg : t.colors.textSecondary }]}>
                      {day.batteryPct}%
                    </Text>
                  </View>
                )}
              </View>

              <RouteFlags flags={day.flags} />
              <RouteMetrics day={day} />

              {nothing ? (
                <View style={[styles.nothing, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.status.error.border }]}>
                  <WifiOff size={20} color={t.colors.status.error.fg} />
                  <Text style={[styles.nothingTitle, { color: t.colors.textPrimary }]}>Nothing received from the phone</Text>
                  <Text style={[styles.muted, { color: t.colors.textSecondary, textAlign: 'center' }]}>
                    {self ? 'Turn on route sharing from your home screen.' : 'The reason, when the phone gave one, is listed below.'}
                  </Text>
                </View>
              ) : (
                <RouteMapView day={day} />
              )}

              {day.summaryOnly && (
                <Text style={[styles.note, { color: t.colors.textSecondary }]}>
                  Route points are kept for 60 days. This day shows its summary only.
                </Text>
              )}

              <RouteTimeline day={day} />

              {self && (
                <View style={styles.footer}>
                  <Radio size={14} color={t.colors.textTertiary} />
                  <Text style={[styles.note, { color: t.colors.textTertiary }]}>
                    This is exactly what your manager sees. Recorded only from check-in to check-out.
                  </Text>
                </View>
              )}
            </>
          )}

          {/* Your own switch: stop (or turn on) route sharing, any day. */}
          {self && <RouteSharingControl />}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  content: { padding: 16, paddingBottom: 48, gap: 14 },
  muted: { fontSize: 13 },
  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  summaryText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  battery: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 'auto' },
  nothing: { borderRadius: 14, borderWidth: 1, borderStyle: 'dashed', padding: 20, alignItems: 'center', gap: 6 },
  nothingTitle: { fontSize: 15, fontWeight: '700' },
  note: { fontSize: 12, lineHeight: 17, flex: 1 },
  footer: { flexDirection: 'row', gap: 6, alignItems: 'flex-start', paddingHorizontal: 4 },
});
