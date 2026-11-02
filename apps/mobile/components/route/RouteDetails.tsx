import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Car, Footprints, LogIn, LogOut, MapPin, Radio, ShieldAlert, TriangleAlert, WifiOff } from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { clock, type DayRoute, type RouteFlag } from '@/lib/route-api';

type Day = NonNullable<DayRoute['day']>;

/** Distance · Moving · Stopped · No route, the last in red when there was any. */
export function RouteMetrics({ day }: { day: Day }) {
  const t = getTheme(useColorScheme());
  const items = [
    { label: 'Distance', value: day.totals.metres > 0 ? day.totals.distanceText : '—', alert: false },
    { label: 'Moving', value: day.totals.movingText, alert: false },
    { label: 'Stopped', value: day.totals.stoppedText, alert: false },
    { label: 'No route', value: day.totals.gapText, alert: day.totals.gapSeconds > 0 },
  ];
  return (
    <View style={styles.metrics}>
      {items.map((m) => (
        <View
          key={m.label}
          style={[styles.metric, { backgroundColor: m.alert ? t.colors.status.error.bg : t.colors.surfaceDefault, borderColor: m.alert ? t.colors.status.error.border : t.colors.borderSubtle }]}
        >
          <Text style={[styles.metricLabel, { color: m.alert ? t.colors.status.error.text : t.colors.textSecondary }]}>{m.label}</Text>
          <Text style={[styles.metricValue, { color: m.alert ? t.colors.status.error.text : t.colors.textPrimary }]}>{m.value}</Text>
        </View>
      ))}
    </View>
  );
}

const FLAG_ICON: Record<RouteFlag['kind'], typeof WifiOff> = {
  mock: ShieldAlert,
  jump: ShieldAlert,
  gap: WifiOff,
  not_shared: WifiOff,
  visit_far: MapPin,
  visit_in_gap: MapPin,
};

/** Everything that doesn't add up, first, in red. */
export function RouteFlags({ flags }: { flags: RouteFlag[] }) {
  const t = getTheme(useColorScheme());
  if (flags.length === 0) return null;
  const e = t.colors.status.error;
  return (
    <View style={[styles.flags, { backgroundColor: e.bg, borderColor: e.border }]} accessibilityRole="summary">
      <View style={styles.flagsHead}>
        <TriangleAlert size={16} color={e.text} />
        <Text style={[styles.flagsTitle, { color: e.text }]}>
          {flags.length === 1 ? '1 thing needs a look' : `${flags.length} things need a look`}
        </Text>
      </View>
      {flags.map((f, i) => {
        const Icon = FLAG_ICON[f.kind];
        return (
          <View key={i} style={styles.flagRow}>
            <Icon size={15} color={e.fg} style={{ marginTop: 2 }} />
            <Text style={[styles.flagText, { color: t.colors.textPrimary }]}>
              <Text style={[styles.flagTime, { color: t.colors.textSecondary }]}>
                {f.until ? `${clock(f.at)}–${clock(f.until)}  ` : `${clock(f.at)}  `}
              </Text>
              {f.text}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** The day in order: check-in, stops, travel, silences, check-out. */
export function RouteTimeline({ day }: { day: Day }) {
  const t = getTheme(useColorScheme());
  let n = 0;
  const rows: React.ReactNode[] = [
    <Row key="in" icon={LogIn} tone="success" at={clock(day.checkInAt)} title="Checked in" />,
  ];
  day.segments.forEach((s, i) => {
    if (s.kind === 'stop') {
      n++;
      rows.push(
        <Row key={i} badge={String(n)} tone="brand" at={clock(s.from)} title={s.place ?? 'Stopped'} detail={`${s.durationText} · until ${clock(s.to)}`} />,
      );
    } else if (s.kind === 'move') {
      rows.push(
        <Row
          key={i}
          icon={s.mode === 'walk' ? Footprints : Car}
          tone="muted"
          at={clock(s.from)}
          title={s.mode === 'walk' ? 'Walked' : 'Travelled'}
          detail={`${s.distanceText} · ${s.durationText}`}
          line
        />,
      );
    } else {
      rows.push(
        <Row
          key={i}
          icon={WifiOff}
          tone="error"
          at={clock(s.from)}
          title={s.ongoing ? 'No route since' : `No route for ${s.durationText}`}
          detail={s.reasonText}
        />,
      );
    }
  });
  rows.push(
    day.checkOutAt ? (
      <Row key="out" icon={LogOut} tone="muted" at={clock(day.checkOutAt)} title="Checked out" last />
    ) : (
      <Row key="now" icon={Radio} tone="success" at="Now" title="Still working" last />
    ),
  );
  return <View style={[styles.timeline, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderSubtle }]}>{rows}</View>;
}

function Row({
  icon: Icon,
  badge,
  tone,
  at,
  title,
  detail,
  line = false,
  last = false,
}: {
  icon?: typeof WifiOff;
  badge?: string;
  tone: 'brand' | 'success' | 'error' | 'muted';
  at: string;
  title: string;
  detail?: string;
  line?: boolean;
  last?: boolean;
}) {
  const t = getTheme(useColorScheme());
  const tones = {
    brand: { bg: t.colors.brandPrimary, fg: t.colors.textOnPrimary },
    success: { bg: t.colors.status.success.bg, fg: t.colors.status.success.fg },
    error: { bg: t.colors.status.error.bg, fg: t.colors.status.error.fg },
    muted: { bg: t.colors.surfaceSunken, fg: t.colors.textSecondary },
  }[tone];
  const rail = tone === 'error' ? t.colors.status.error.border : line ? `${t.colors.brandPrimary}66` : t.colors.borderDefault;
  return (
    <View style={styles.row}>
      <Text style={[styles.rowTime, { color: t.colors.textSecondary }]}>{at}</Text>
      <View style={styles.rowRail}>
        {!last && <View style={[styles.rail, { backgroundColor: rail }]} />}
        <View style={[styles.rowIcon, { backgroundColor: tones.bg }]}>
          {badge ? <Text style={[styles.badge, { color: tones.fg }]}>{badge}</Text> : Icon ? <Icon size={16} color={tones.fg} /> : null}
        </View>
      </View>
      <View style={styles.rowBody}>
        <Text style={[styles.rowTitle, { color: tone === 'error' ? t.colors.status.error.text : t.colors.textPrimary }]}>{title}</Text>
        {detail ? <Text style={[styles.rowDetail, { color: t.colors.textSecondary }]}>{detail}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: { flexBasis: '47%', flexGrow: 1, borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10 },
  metricLabel: { fontSize: 12, fontWeight: '600' },
  metricValue: { fontSize: 20, fontWeight: '700', marginTop: 2, fontVariant: ['tabular-nums'] },
  flags: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 8 },
  flagsHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  flagsTitle: { fontSize: 14, fontWeight: '700' },
  flagRow: { flexDirection: 'row', gap: 8 },
  flagText: { flex: 1, fontSize: 14, lineHeight: 20 },
  flagTime: { fontSize: 12, fontVariant: ['tabular-nums'] },
  timeline: { borderRadius: 14, borderWidth: 1, paddingVertical: 14, paddingRight: 14 },
  row: { flexDirection: 'row', minHeight: 52 },
  rowTime: { width: 64, textAlign: 'right', fontSize: 12, paddingTop: 8, fontVariant: ['tabular-nums'] },
  rowRail: { width: 48, alignItems: 'center' },
  rail: { position: 'absolute', top: 34, bottom: 0, width: 2, borderRadius: 1 },
  rowIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  badge: { fontSize: 13, fontWeight: '800' },
  rowBody: { flex: 1, paddingTop: 5, paddingBottom: 12 },
  rowTitle: { fontSize: 15, fontWeight: '600' },
  rowDetail: { fontSize: 13, marginTop: 1 },
});
