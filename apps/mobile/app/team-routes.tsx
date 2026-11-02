import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import MapView, { Marker, PROVIDER_GOOGLE } from 'react-native-maps';
import { BatteryLow, ChevronRight, MapPinOff, TriangleAlert, UserRoundCog } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { useToast } from '@/components/ui/Toast';
import { Sheet } from '@/components/ui/Sheet';
import { StatusChip } from '@/components/ui/StatusChip';
import { EmptyState } from '@/components/ui/EmptyState';
import { DayPicker, RouteHeader } from '@/components/route/RouteHeader';
import { MAPS_READY } from '@/components/route/RouteMapView';
import { clock, routeApi, type LiveStatus, type TeamRoutes } from '@/lib/route-api';

type Tone = 'success' | 'info' | 'error' | 'neutral';
const TONE: Record<LiveStatus, Tone> = {
  moving: 'success',
  stopped: 'info',
  offline: 'error',
  not_sharing: 'error',
  checked_out: 'neutral',
  not_checked_in: 'neutral',
};

function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/**
 * Team routes (ROUTE-TRACKING.md §6): everyone you look after whose route
 * is recorded, where each was last seen, problems first. Tap a person to
 * find them on the map; tap again for their whole day.
 */
export default function TeamRoutesScreen() {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const toast = useToast();
  const map = useRef<MapView>(null);
  const [date, setDate] = useState<string | undefined>(undefined);
  const [data, setData] = useState<TeamRoutes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [chooser, setChooser] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      const res = await routeApi.team(date);
      if (res.ok) {
        setData(res.data);
        setError(null);
      } else setError(res.error);
      setLoading(false);
      setRefreshing(false);
    },
    [date],
  );

  useEffect(() => {
    load();
  }, [load]);

  const isToday = Boolean(data && data.date === data.today);
  useEffect(() => {
    if (!isToday) return;
    const id = setInterval(() => AppState.currentState === 'active' && load(true), 60_000);
    return () => clearInterval(id);
  }, [isToday, load]);

  const pins = useMemo(() => (data?.people ?? []).filter((p) => p.last), [data]);
  useEffect(() => {
    if (!MAPS_READY || pins.length === 0) return;
    const id = setTimeout(() => {
      map.current?.fitToCoordinates(
        pins.map((p) => ({ latitude: p.last!.lat, longitude: p.last!.lng })),
        { edgePadding: { top: 60, right: 60, bottom: 60, left: 60 }, animated: false },
      );
    }, 300);
    return () => clearTimeout(id);
  }, [pins]);

  const counts = useMemo(() => {
    const people = data?.people ?? [];
    return {
      tracked: people.length,
      live: people.filter((p) => p.status === 'moving' || p.status === 'stopped').length,
      look: people.filter((p) => p.status === 'offline' || p.status === 'not_sharing' || p.flagCount > 0).length,
    };
  }, [data]);

  function choose(id: string) {
    const p = data?.people.find((x) => x.membershipId === id);
    if (focus === id || !p?.last) {
      router.push({ pathname: '/route-day', params: { membershipId: id, date: data?.date, name: p?.name } } as never);
      return;
    }
    setFocus(id);
    map.current?.animateCamera({ center: { latitude: p.last.lat, longitude: p.last.lng }, zoom: 15 }, { duration: 400 });
  }

  async function flip(id: string, enabled: boolean) {
    setSaving(id);
    const res = await routeApi.setTracked(id, enabled);
    setSaving(null);
    if (res.ok) {
      toast.success(res.message);
      load(true);
    } else toast.error(res.error);
  }

  const markerColor = (s: LiveStatus) =>
    ({
      moving: t.colors.status.success.fg,
      stopped: t.colors.brandPrimary,
      offline: t.colors.status.error.fg,
      not_sharing: t.colors.status.error.fg,
      checked_out: t.colors.status.neutral.fg,
      not_checked_in: t.colors.status.neutral.fg,
    })[s];

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'left', 'right']}>
      <RouteHeader
        eyebrow="Field visits"
        title="Team routes"
        action={
          data?.canChooseTracked ? (
            <TouchableOpacity
              onPress={() => setChooser(true)}
              style={[styles.iconBtn, { backgroundColor: t.colors.brandPrimarySubtle }]}
              accessibilityLabel="Choose who is tracked"
            >
              <UserRoundCog size={18} color={t.colors.brandPrimary} />
            </TouchableOpacity>
          ) : undefined
        }
      />
      {loading && !data ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.colors.brandPrimary} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} tintColor={t.colors.brandPrimary} />}
        >
          {error && !data ? (
            <EmptyState title="Couldn't load your team's routes." body={error} />
          ) : data && !data.companyOn ? (
            <EmptyState title="Route tracking is off." body="An admin can turn it on in Settings → Field visits on the website." />
          ) : data ? (
            <>
              <DayPicker date={data.date} today={data.today} onChange={setDate} />

              <View style={styles.counts}>
                <Count label="Tracked" value={counts.tracked} />
                <Count label={isToday ? 'Out and about' : 'Worked'} value={isToday ? counts.live : data.people.filter((p) => p.checkInAt).length} />
                <Count label="Need a look" value={counts.look} alert={counts.look > 0} />
              </View>

              {MAPS_READY && pins.length > 0 ? (
                <View style={[styles.map, { borderColor: t.colors.borderSubtle }]}>
                  <MapView
                    ref={map}
                    provider={PROVIDER_GOOGLE}
                    style={StyleSheet.absoluteFill}
                    initialRegion={{ latitude: pins[0].last!.lat, longitude: pins[0].last!.lng, latitudeDelta: 0.2, longitudeDelta: 0.2 }}
                    toolbarEnabled={false}
                    showsPointsOfInterests={false}
                  >
                    {pins.map((p) => (
                      <Marker
                        key={p.membershipId}
                        coordinate={{ latitude: p.last!.lat, longitude: p.last!.lng }}
                        title={p.name}
                        description={`${p.statusText} · seen ${clock(p.last!.at)}`}
                        onCalloutPress={() => choose(p.membershipId)}
                        anchor={{ x: 0.5, y: 0.5 }}
                        tracksViewChanges={false}
                        zIndex={focus === p.membershipId ? 50 : 10}
                      >
                        <View
                          style={[
                            styles.pin,
                            {
                              backgroundColor: markerColor(p.status),
                              borderColor: p.flagCount > 0 ? t.colors.status.error.fg : '#FFFFFF',
                            },
                          ]}
                        >
                          <Text style={styles.pinText}>{initials(p.name)}</Text>
                        </View>
                      </Marker>
                    ))}
                  </MapView>
                </View>
              ) : (
                <View style={[styles.noMap, { backgroundColor: t.colors.surfaceSunken, borderColor: t.colors.borderDefault }]}>
                  <MapPinOff size={18} color={t.colors.textTertiary} />
                  <Text style={[styles.small, { color: t.colors.textSecondary }]}>
                    {pins.length === 0 ? 'No positions yet.' : "The map can't be shown here."}
                  </Text>
                </View>
              )}

              {data.people.length === 0 ? (
                <EmptyState
                  title="Nobody's route is recorded yet."
                  body={data.canChooseTracked ? 'Tap the person icon above to choose who is tracked.' : 'Ask an admin to switch route tracking on for your team.'}
                />
              ) : (
                <View style={[styles.list, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderSubtle }]}>
                  {data.people.map((p, i) => (
                    <TouchableOpacity
                      key={p.membershipId}
                      onPress={() => choose(p.membershipId)}
                      style={[
                        styles.person,
                        i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.borderDefault },
                        focus === p.membershipId && { backgroundColor: t.colors.brandPrimarySubtle },
                      ]}
                      accessibilityLabel={`${p.name}, ${p.statusText}`}
                      accessibilityHint={p.last ? 'Shows them on the map; tap again to open their day' : 'Opens their day'}
                    >
                      <View style={[styles.avatar, { backgroundColor: t.colors.surfaceSunken, borderColor: markerColor(p.status) }]}>
                        <Text style={[styles.avatarText, { color: t.colors.textSecondary }]}>{initials(p.name)}</Text>
                      </View>
                      <View style={styles.personBody}>
                        <View style={styles.nameRow}>
                          <Text style={[styles.name, { color: t.colors.textPrimary }]} numberOfLines={1}>
                            {p.name}
                          </Text>
                          {p.flagCount > 0 && (
                            <View style={[styles.flag, { backgroundColor: t.colors.status.error.bg }]}>
                              <TriangleAlert size={11} color={t.colors.status.error.text} />
                              <Text style={[styles.flagText, { color: t.colors.status.error.text }]}>{p.flagCount}</Text>
                            </View>
                          )}
                        </View>
                        <View style={styles.statusRow}>
                          <StatusChip status={{ key: p.status, label: p.statusText, tone: TONE[p.status] }} size="sm" />
                          <Text style={[styles.small, { color: t.colors.textSecondary }]} numberOfLines={1}>
                            {detail(p, isToday)}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.right}>
                        <Text style={[styles.km, { color: t.colors.textPrimary }]}>{p.distanceM > 0 ? p.distanceText : '—'}</Text>
                        {isToday && p.batteryPct !== null && p.batteryPct <= 15 ? (
                          <View style={styles.batt}>
                            <BatteryLow size={13} color={t.colors.status.warning.fg} />
                            <Text style={[styles.small, { color: t.colors.status.warning.fg }]}>{p.batteryPct}%</Text>
                          </View>
                        ) : null}
                      </View>
                      <ChevronRight size={18} color={t.colors.textTertiary} />
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              <Text style={[styles.note, { color: t.colors.textTertiary }]}>
                Recorded only between check-in and check-out. Each person sees their own route exactly as you do, and opening
                someone&apos;s day is written to the activity log.
              </Text>
            </>
          ) : null}
        </ScrollView>
      )}

      <Sheet open={chooser} onClose={() => setChooser(false)} title="Who's tracked">
        <Text style={[styles.sheetIntro, { color: t.colors.textSecondary }]}>
          Their route is recorded from check-in to check-out, once they agree on their phone.
        </Text>
        <ScrollView style={{ maxHeight: 420 }}>
          {(data?.team ?? []).map((m) => (
            <View key={m.membershipId} style={[styles.switchRow, { borderBottomColor: t.colors.borderSubtle }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.name, { color: t.colors.textPrimary }]}>{m.name}</Text>
                {m.designation ? <Text style={[styles.small, { color: t.colors.textSecondary }]}>{m.designation}</Text> : null}
              </View>
              {saving === m.membershipId ? (
                <ActivityIndicator color={t.colors.brandPrimary} />
              ) : (
                <Switch
                  value={m.enrolled}
                  disabled={saving !== null}
                  onValueChange={(v) => flip(m.membershipId, v)}
                  trackColor={{ true: t.colors.brandPrimary, false: t.colors.borderStrong }}
                  thumbColor="#FFFFFF"
                  accessibilityLabel={`Track ${m.name}'s route`}
                />
              )}
            </View>
          ))}
        </ScrollView>
      </Sheet>
    </SafeAreaView>
  );
}

function detail(p: TeamRoutes['people'][number], isToday: boolean): string {
  if (!p.checkInAt) return isToday ? 'Not checked in yet' : "Didn't check in";
  if (p.status === 'not_sharing') return `In ${clock(p.checkInAt)} · nothing received`;
  if (p.status === 'checked_out') return p.checkOutAt ? `${clock(p.checkInAt)}–${clock(p.checkOutAt)}` : `In ${clock(p.checkInAt)}`;
  return p.last ? `Seen ${clock(p.last.at)}` : `In ${clock(p.checkInAt)}`;
}

function Count({ label, value, alert = false }: { label: string; value: number; alert?: boolean }) {
  const t = getTheme(useColorScheme());
  const e = t.colors.status.error;
  return (
    <View style={[styles.count, { backgroundColor: alert ? e.bg : t.colors.surfaceDefault, borderColor: alert ? e.border : t.colors.borderSubtle }]}>
      <Text style={[styles.countValue, { color: alert ? e.text : t.colors.textPrimary }]}>{value}</Text>
      <Text style={[styles.countLabel, { color: alert ? e.text : t.colors.textSecondary }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, paddingBottom: 48, gap: 14 },
  iconBtn: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  counts: { flexDirection: 'row', gap: 8 },
  count: { flex: 1, borderRadius: 12, borderWidth: 1, paddingVertical: 10, paddingHorizontal: 12 },
  countValue: { fontSize: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
  countLabel: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  map: { height: 300, borderRadius: 14, overflow: 'hidden', borderWidth: 1 },
  noMap: { height: 96, borderRadius: 14, borderWidth: 1, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', gap: 6 },
  pin: { width: 36, height: 36, borderRadius: 18, borderWidth: 2.5, alignItems: 'center', justifyContent: 'center' },
  pinText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  list: { borderRadius: 14, borderWidth: 1, overflow: 'hidden' },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, minHeight: 64 },
  avatar: { width: 42, height: 42, borderRadius: 21, borderWidth: 2.5, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 14, fontWeight: '700' },
  personBody: { flex: 1, minWidth: 0, gap: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  flag: { flexDirection: 'row', alignItems: 'center', gap: 2, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 },
  flagText: { fontSize: 11, fontWeight: '700' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  small: { fontSize: 12 },
  right: { alignItems: 'flex-end', gap: 2 },
  km: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  batt: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  note: { fontSize: 12, lineHeight: 17, paddingHorizontal: 4 },
  sheetIntro: { fontSize: 14, lineHeight: 20, marginBottom: 8 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
});
